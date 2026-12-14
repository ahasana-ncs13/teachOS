import { httpError } from '../jarvis/errors.js'
import { createOllamaProvider } from './ollamaProvider.js'

const REQUIRED_METHODS = ['generateResponse', 'generateEmbedding', 'checkHealth', 'getModelInfo']

export function assertAiProviderInterface(provider) {
  if (!provider || typeof provider !== 'object') {
    throw httpError('AI provider instance is missing.', 500, 'AI_PROVIDER_INVALID')
  }
  for (const method of REQUIRED_METHODS) {
    if (typeof provider[method] !== 'function') {
      throw httpError(`AI provider is missing required method '${method}'.`, 500, 'AI_PROVIDER_INVALID')
    }
  }
  return provider
}

export function createAiProvider(options = {}, deps = {}) {
  const providerType = String(options.provider ?? process.env.AI_PROVIDER ?? 'ollama').trim().toLowerCase()
  if (providerType === 'ollama') {
    return assertAiProviderInterface(createOllamaProvider(options, deps))
  }
  throw httpError(
    `Unsupported AI provider '${providerType}'. TeachOS requires a free-first local provider (ollama).`,
    500,
    'AI_PROVIDER_UNSUPPORTED',
  )
}

export function getAiProvider(options = {}, deps = {}) {
  return createAiProvider(options, deps)
}
