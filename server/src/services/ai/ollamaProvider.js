import { httpError } from '../jarvis/errors.js'

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
const DEFAULT_CHAT_MODEL = 'qwen2.5'
const DEFAULT_EMBEDDING_MODEL = 'nomic-embed-text'
const DEFAULT_TIMEOUT_MS = 30000

function normalizeBaseUrl(rawUrl) {
  const value = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : DEFAULT_OLLAMA_BASE_URL
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw httpError('OLLAMA_BASE_URL must be a valid HTTP or HTTPS URL.', 500, 'AI_CONFIG_INVALID')
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw httpError('OLLAMA_BASE_URL must use HTTP or HTTPS.', 500, 'AI_CONFIG_INVALID')
  }
  return value.replace(/\/+$/, '')
}

function normalizeTimeout(rawTimeout) {
  if (rawTimeout === undefined || rawTimeout === null || rawTimeout === '') return DEFAULT_TIMEOUT_MS
  const parsed = Number(rawTimeout)
  if (!Number.isFinite(parsed) || parsed < 1000 || parsed > 120000) {
    return DEFAULT_TIMEOUT_MS
  }
  return Math.round(parsed)
}

function modelMatches(installedName, configuredName) {
  if (!installedName || !configuredName) return false
  if (installedName === configuredName) return true
  const baseInstalled = installedName.split(':')[0]
  return baseInstalled === configuredName && !configuredName.includes(':')
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal })
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw httpError('The AI assistant took too long to respond. Please try again.', 504, 'AI_TIMEOUT')
    }
    throw httpError('The local AI engine is currently offline or unreachable.', 503, 'AI_UNAVAILABLE')
  } finally {
    clearTimeout(timer)
  }
}

async function readJsonSafely(response) {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export function createOllamaProvider(config = {}, deps = {}) {
  const baseUrl = normalizeBaseUrl(config.baseUrl ?? process.env.OLLAMA_BASE_URL)
  const chatModel = typeof (config.chatModel ?? process.env.OLLAMA_CHAT_MODEL) === 'string' &&
    (config.chatModel ?? process.env.OLLAMA_CHAT_MODEL).trim()
    ? (config.chatModel ?? process.env.OLLAMA_CHAT_MODEL).trim()
    : DEFAULT_CHAT_MODEL
  const embeddingModel = typeof (config.embeddingModel ?? process.env.OLLAMA_EMBEDDING_MODEL) === 'string' &&
    (config.embeddingModel ?? process.env.OLLAMA_EMBEDDING_MODEL).trim()
    ? (config.embeddingModel ?? process.env.OLLAMA_EMBEDDING_MODEL).trim()
    : DEFAULT_EMBEDDING_MODEL
  const timeoutMs = normalizeTimeout(config.timeoutMs ?? process.env.OLLAMA_TIMEOUT_MS)
  const fetchImpl = deps.fetch || globalThis.fetch

  if (typeof fetchImpl !== 'function') {
    throw httpError('Global fetch is unavailable in this Node runtime.', 500, 'AI_RUNTIME_UNSUPPORTED')
  }

  function getModelInfo() {
    return {
      provider: 'ollama',
      chatModel,
      embeddingModel,
      timeoutMs,
      configured: Boolean(baseUrl),
    }
  }

  async function checkHealth(options = {}) {
    const healthTimeout = normalizeTimeout(options.timeoutMs ?? Math.min(timeoutMs, 5000))
    try {
      const response = await fetchWithTimeout(
        fetchImpl,
        `${baseUrl}/api/tags`,
        { method: 'GET', headers: { Accept: 'application/json' } },
        healthTimeout,
      )
      if (!response.ok) {
        return {
          available: false,
          status: 'offline',
          provider: 'ollama',
          chatModel,
          embeddingModel,
          chatModelAvailable: false,
          embeddingModelAvailable: false,
          installedModels: [],
          reason: `Ollama health check returned HTTP ${response.status}.`,
        }
      }

      const payload = await readJsonSafely(response)
      const models = Array.isArray(payload?.models)
        ? payload.models.map((item) => item?.name).filter((name) => typeof name === 'string')
        : []
      const chatModelAvailable = models.some((name) => modelMatches(name, chatModel))
      const embeddingModelAvailable = models.some((name) => modelMatches(name, embeddingModel))

      return {
        available: chatModelAvailable,
        status: chatModelAvailable ? 'online' : 'model_missing',
        provider: 'ollama',
        chatModel,
        embeddingModel,
        chatModelAvailable,
        embeddingModelAvailable,
        installedModels: models,
        reason: chatModelAvailable
          ? null
          : `Ollama is running, but configured chat model '${chatModel}' is not pulled.`,
      }
    } catch (error) {
      return {
        available: false,
        status: 'offline',
        provider: 'ollama',
        chatModel,
        embeddingModel,
        chatModelAvailable: false,
        embeddingModelAvailable: false,
        installedModels: [],
        reason: error?.message || 'Local AI engine is offline.',
      }
    }
  }

  async function generateResponse({
    messages,
    systemPrompt = '',
    temperature = 0.3,
    maxTokens = 512,
    timeoutMs: requestTimeoutMs,
  } = {}) {
    if (!Array.isArray(messages) || messages.length === 0) {
      throw httpError('At least one message is required for AI generation.', 400, 'INVALID_AI_MESSAGES')
    }

    const sanitizedMessages = []
    if (typeof systemPrompt === 'string' && systemPrompt.trim()) {
      sanitizedMessages.push({ role: 'system', content: systemPrompt.trim() })
    }

    for (const msg of messages) {
      if (!msg || typeof msg !== 'object' || !['system', 'user', 'assistant'].includes(msg.role) || typeof msg.content !== 'string' || !msg.content.trim()) {
        throw httpError('Each AI message must have a valid role and non-empty string content.', 400, 'INVALID_AI_MESSAGES')
      }
      sanitizedMessages.push({ role: msg.role, content: msg.content.trim() })
    }

    const effectiveTimeout = normalizeTimeout(requestTimeoutMs ?? timeoutMs)
    const startedAt = Date.now()
    const response = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          model: chatModel,
          messages: sanitizedMessages,
          stream: false,
          options: {
            temperature: Number.isFinite(temperature) ? Math.max(0, Math.min(1, temperature)) : 0.3,
            num_predict: Number.isInteger(maxTokens) && maxTokens > 0 ? Math.min(maxTokens, 2048) : 512,
          },
        }),
      },
      effectiveTimeout,
    )

    const payload = await readJsonSafely(response)
    if (!response.ok) {
      if (response.status === 404) {
        throw httpError(
          `Configured Ollama chat model '${chatModel}' is unavailable.`,
          503,
          'AI_MODEL_UNAVAILABLE',
        )
      }
      throw httpError(
        payload?.error || 'The local AI engine failed to generate a response.',
        502,
        'AI_PROVIDER_ERROR',
      )
    }

    const text = typeof payload?.message?.content === 'string' ? payload.message.content.trim() : ''
    if (!text) {
      throw httpError('The AI engine returned an empty response.', 502, 'AI_EMPTY_RESPONSE')
    }

    return {
      text,
      model: payload?.model || chatModel,
      provider: 'ollama',
      durationMs: Math.max(0, Date.now() - startedAt),
      usage: {
        promptTokens: Number.isFinite(payload?.prompt_eval_count) ? payload.prompt_eval_count : null,
        completionTokens: Number.isFinite(payload?.eval_count) ? payload.eval_count : null,
      },
    }
  }

  async function generateEmbedding(input, options = {}) {
    const inputs = Array.isArray(input) ? input : [input]
    if (!inputs.length || inputs.some((item) => typeof item !== 'string' || !item.trim())) {
      throw httpError('Embedding input must be a non-empty string or array of strings.', 400, 'INVALID_EMBEDDING_INPUT')
    }

    const cleanedInputs = inputs.map((item) => item.trim())
    const effectiveTimeout = normalizeTimeout(options.timeoutMs ?? timeoutMs)

    const embedResponse = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/api/embed`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          model: embeddingModel,
          input: cleanedInputs,
        }),
      },
      effectiveTimeout,
    )

    let vectors = null
    if (embedResponse.ok) {
      const payload = await readJsonSafely(embedResponse)
      vectors = Array.isArray(payload?.embeddings) ? payload.embeddings : null
    } else if (embedResponse.status === 404) {
      const payload = await readJsonSafely(embedResponse)
      if (typeof payload?.error === 'string' && payload.error.toLowerCase().includes('model')) {
        throw httpError(`Configured Ollama embedding model '${embeddingModel}' is unavailable.`, 503, 'AI_MODEL_UNAVAILABLE')
      }
      // Fallback for older Ollama releases that only expose /api/embeddings
      vectors = []
      for (const item of cleanedInputs) {
        const legacyRes = await fetchWithTimeout(
          fetchImpl,
          `${baseUrl}/api/embeddings`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ model: embeddingModel, prompt: item }),
          },
          effectiveTimeout,
        )
        const legacyPayload = await readJsonSafely(legacyRes)
        if (!legacyRes.ok) {
          throw httpError(
            legacyPayload?.error || `Configured Ollama embedding model '${embeddingModel}' is unavailable.`,
            legacyRes.status === 404 ? 503 : 502,
            legacyRes.status === 404 ? 'AI_MODEL_UNAVAILABLE' : 'AI_PROVIDER_ERROR',
          )
        }
        vectors.push(legacyPayload?.embedding)
      }
    } else {
      const payload = await readJsonSafely(embedResponse)
      throw httpError(
        payload?.error || 'The local AI engine failed to generate embeddings.',
        502,
        'AI_PROVIDER_ERROR',
      )
    }

    if (
      !Array.isArray(vectors) ||
      vectors.length !== cleanedInputs.length ||
      vectors.some((vec) => !Array.isArray(vec) || vec.length === 0 || vec.some((n) => !Number.isFinite(n)))
    ) {
      throw httpError('The AI engine returned invalid embedding vectors.', 502, 'AI_INVALID_EMBEDDING')
    }

    return {
      embeddings: vectors,
      model: embeddingModel,
      provider: 'ollama',
      dimensions: vectors[0].length,
    }
  }

  return Object.freeze({
    providerName: 'ollama',
    getModelInfo,
    checkHealth,
    generateResponse,
    generateEmbedding,
  })
}
