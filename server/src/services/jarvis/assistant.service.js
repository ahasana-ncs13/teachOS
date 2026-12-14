import { parseObjectId, sanitizeInput, validatePagination } from '../../utils/validation.js'
import { getAiProvider } from '../ai/aiProvider.js'
import { buildJarvisAssistantPrompt, buildOfflineAssistantFallback } from '../ai/promptBuilder.js'
import { getStudentAcademicContext } from './context.service.js'
import { dateInTimezone } from './dateUtils.js'
import { httpError } from './errors.js'
import { generateStudyPlan, getBacklogSummary } from './planner.service.js'
import { getStudyProgressOverview } from './progress.service.js'
import { getActiveStudySession } from './sessions.service.js'
import { STUDY_LANGUAGES } from './studyConstants.js'

const CHAT_FIELDS = ['message', 'conversationId', 'conversationType', 'language']
const ALLOWED_CHAT_TYPES = ['general_assistant', 'study_planning', 'backlog_assistance']
const AI_FALLBACK_CODES = new Set([
  'AI_UNAVAILABLE',
  'AI_TIMEOUT',
  'AI_MODEL_UNAVAILABLE',
  'AI_EMPTY_RESPONSE',
  'AI_PROVIDER_ERROR',
])

const WORD_NUMBERS = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  half: 0.5,
}

export function parseStudyDurationMinutes(text) {
  if (typeof text !== 'string') return null
  const lower = text.toLowerCase()

  const hm = lower.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b(?:\s*(?:and\s*)?(\d+)\s*(?:m|min|mins|minute|minutes)\b)?/)
  if (hm) {
    const mins = Math.round(Number(hm[1]) * 60) + (hm[2] ? Number(hm[2]) : 0)
    return mins >= 15 && mins <= 720 ? mins : null
  }

  const wordHour = lower.match(/\b(one|two|three|four|five|six|half)\s*(?:-\s*)?(?:hour|hours|hr|hrs)\b/)
  if (wordHour) {
    const mins = Math.round(WORD_NUMBERS[wordHour[1]] * 60)
    return mins >= 15 && mins <= 720 ? mins : null
  }

  const minsOnly = lower.match(/(\d+)\s*(?:m|min|mins|minute|minutes)\b/)
  if (minsOnly) {
    const mins = Number(minsOnly[1])
    return mins >= 15 && mins <= 720 ? mins : null
  }

  return null
}

export function detectJarvisIntent(text) {
  const lower = String(text || '').toLowerCase()
  const mentionsDuration = parseStudyDurationMinutes(lower) !== null
  if (
    /\b(create|make|build|generate|adjust|reschedule|update|replan)\b.*\b(plan|schedule)\b/.test(lower) ||
    /\bmissed\b.*\b(yesterday|plan|session|study)\b/.test(lower) ||
    (mentionsDuration && /\b(today|have|only|plan|study|hours?|minutes?)\b/.test(lower))
  ) {
    return 'plan_generate'
  }
  if (/\b(backlog|unfinished|behind|overdue|catch up|recovery)\b/.test(lower)) {
    return 'backlog'
  }
  if (/\b(progress|weak|weakest|streak|hours|consistency|how am i doing|summary)\b/.test(lower)) {
    return 'progress'
  }
  if (/\b(what should i study|study first|today|plan|schedule|next lesson)\b/.test(lower)) {
    return 'plan_view'
  }
  return 'general'
}

function buildConversationTitle(message) {
  const clean = String(message || '').replace(/\s+/g, ' ').trim()
  if (!clean) return 'PROTTOY AI Study Chat'
  return clean.length <= 72 ? clean : `${clean.slice(0, 69)}...`
}

function publicConversationSummary(doc) {
  const messages = Array.isArray(doc.messages) ? doc.messages : []
  const lastMessage = messages[messages.length - 1]
  return {
    _id: doc._id,
    title: doc.title || 'PROTTOY AI Study Chat',
    conversationType: doc.conversationType || 'general_assistant',
    listingId: doc.listingId || null,
    messageCount: messages.length,
    lastMessagePreview: lastMessage?.content
      ? (lastMessage.content.length > 100 ? `${lastMessage.content.slice(0, 97)}...` : lastMessage.content)
      : '',
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }
}

function publicConversation(doc) {
  return {
    _id: doc._id,
    title: doc.title || 'PROTTOY AI Study Chat',
    conversationType: doc.conversationType || 'general_assistant',
    listingId: doc.listingId || null,
    messages: (doc.messages || []).map((msg) => ({
      role: msg.role,
      content: msg.content,
      citations: Array.isArray(msg.citations) ? msg.citations : [],
      metadata: msg.metadata || {},
      createdAt: msg.createdAt,
    })),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }
}

function buildIntentOfflineReply({ intent, academicContext, todayPlan, backlog, progressOverview }) {
  if (!academicContext?.enrollments?.length) {
    return buildOfflineAssistantFallback({ academicContext, todayPlan, backlog, progressOverview })
  }

  if (intent === 'plan_generate' || intent === 'plan_view') {
    if (!todayPlan?.tasks?.length) {
      return 'AI explanations are currently offline. According to your TeachOS records, there are no pending study tasks scheduled for today—either your backlog is clear or your daily available study minutes are set to 0.'
    }
    const items = todayPlan.tasks.slice(0, 5).map((task, idx) => (
      `${idx + 1}. ${task.title}${task.courseName ? ` (${task.courseName})` : ''} — ${task.estimatedMinutes} min` +
      (task.startTime && task.endTime ? ` [${task.startTime}–${task.endTime}]` : '')
    ))
    return [
      `AI chat is currently offline, so here is your deterministic study plan for ${todayPlan.date} (${todayPlan.totalPlannedMinutes} min total):`,
      ...items,
    ].join('\n')
  }

  if (intent === 'backlog') {
    if (!backlog?.totalItems) {
      return 'AI explanations are currently offline. Good news: your TeachOS academic backlog currently has 0 pending lessons, assignments, or tasks.'
    }
    const topItems = (backlog.items || []).slice(0, 3).map((item) => `"${item.title}" (${item.courseName})`).join(', ')
    const clearance = backlog.expectedClearanceDate
      ? ` Estimated clearance date at ${backlog.dailyAvailableMinutes} min/day: ${backlog.expectedClearanceDate}.`
      : ` Estimated clearance date is unavailable because ${backlog.unknownDurationCount} item(s) do not have recorded durations.`
    return `AI explanations are currently offline. You currently have ${backlog.totalItems} backlog item(s) (${backlog.knownEstimatedMinutes} known minutes). Top priority items: ${topItems}.${clearance}`
  }

  if (intent === 'progress') {
    const lessons = progressOverview?.lessons || {}
    const studyTime = progressOverview?.studyTime || {}
    const consistency = progressOverview?.consistency || {}
    const weakList = (progressOverview?.weakTopics || []).slice(0, 3).map((w) => `${w.topic} (${w.courseName})`).join(', ')
    return [
      `AI explanations are currently offline. Verified TeachOS progress: ${lessons.completedLessons || 0}/${lessons.totalLessons || 0} published lessons completed (${lessons.overallProgressPercent || 0}%).`,
      `Verified study time: ${studyTime.todayActualMinutes || 0} min today, ${studyTime.weeklyActualMinutes || 0} min this week, ${consistency.currentStreakDays || 0}-day streak.`,
      weakList ? `Flagged weak topics: ${weakList}.` : 'No flagged weak topics recorded.',
    ].join(' ')
  }

  return buildOfflineAssistantFallback({ academicContext, todayPlan, backlog, progressOverview })
}

async function getLatestTodayPlan(database, studentUid, timezone, now) {
  const todayDate = dateInTimezone(now, timezone)
  const existing = await database.collection('studyPlans').findOne({
    studentUid,
    planType: 'daily',
    date: todayDate,
    status: 'active',
  })
  if (existing) return existing
  return database.collection('studyPlans').findOne(
    { studentUid, status: 'active' },
    { sort: { date: -1, generatedAt: -1 } },
  )
}

export async function getJarvisSummary(database, studentUid, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const aiProvider = options.aiProvider || getAiProvider()
  const [aiHealth, academicContext, backlog, progressOverview, activeSession] = await Promise.all([
    aiProvider.checkHealth(),
    getStudentAcademicContext(database, studentUid, { now }),
    getBacklogSummary(database, studentUid, { now }),
    getStudyProgressOverview(database, studentUid, { now }),
    getActiveStudySession(database, studentUid, { now }),
  ])
  const todayPlan = await getLatestTodayPlan(database, studentUid, academicContext.timezone, now)

  return {
    generatedAt: now.toISOString(),
    aiHealth: {
      available: aiHealth.available,
      status: aiHealth.status,
      provider: aiHealth.provider,
      chatModel: aiHealth.chatModel,
      reason: aiHealth.reason,
    },
    preferences: academicContext.preferences,
    todayPlan,
    backlog,
    progressOverview,
    activeSession,
    recommendedTask: todayPlan?.tasks?.find((task) => task.status === 'pending') || backlog?.items?.[0] || null,
  }
}

export async function listJarvisConversations(database, studentUid, query = {}) {
  const { page, limit, skip } = validatePagination(query)
  const filter = { studentUid, status: { $ne: 'removed' } }
  if (query.conversationType) {
    if (!ALLOWED_CHAT_TYPES.includes(query.conversationType)) {
      throw httpError('Invalid conversationType filter.', 400, 'INVALID_ENUM')
    }
    filter.conversationType = query.conversationType
  }

  const collection = database.collection('aiConversations')
  const [items, total] = await Promise.all([
    collection.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).toArray(),
    collection.countDocuments(filter),
  ])

  return {
    conversations: items.map(publicConversationSummary),
    page,
    limit,
    total,
  }
}

export async function getJarvisConversation(database, studentUid, conversationId) {
  const objectId = parseObjectId(conversationId, 'conversationId')
  const doc = await database.collection('aiConversations').findOne({
    _id: objectId,
    studentUid,
    status: { $ne: 'removed' },
  })
  if (!doc) throw httpError('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND')
  return publicConversation(doc)
}

export async function deleteJarvisConversation(database, studentUid, conversationId, options = {}) {
  const objectId = parseObjectId(conversationId, 'conversationId')
  const now = options.now instanceof Date ? options.now : new Date()
  const result = await database.collection('aiConversations').findOneAndUpdate(
    { _id: objectId, studentUid, status: { $ne: 'removed' } },
    { $set: { status: 'removed', removedAt: now, removedBy: studentUid, updatedAt: now } },
    { returnDocument: 'after' },
  )
  if (!result) throw httpError('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND')
  return { removed: true, _id: result._id }
}

export async function chatWithJarvis(database, studentUid, body = {}, options = {}) {
  const data = sanitizeInput(body || {}, CHAT_FIELDS)
  if (typeof data.message !== 'string' || !data.message.trim() || data.message.trim().length > 2000) {
    throw httpError('message is required and must be 2,000 characters or fewer.', 400, 'INVALID_CHAT_MESSAGE')
  }
  if (data.conversationType !== undefined && !ALLOWED_CHAT_TYPES.includes(data.conversationType)) {
    throw httpError('Invalid conversationType.', 400, 'INVALID_ENUM')
  }
  if (data.language !== undefined && !STUDY_LANGUAGES.includes(data.language)) {
    throw httpError(`language must be one of: ${STUDY_LANGUAGES.join(', ')}.`, 400, 'INVALID_LANGUAGE')
  }

  const now = options.now instanceof Date ? options.now : new Date()
  const messageText = data.message.trim()
  const intent = detectJarvisIntent(messageText)

  let existingConversation = null
  if (data.conversationId) {
    const convObjectId = parseObjectId(data.conversationId, 'conversationId')
    existingConversation = await database.collection('aiConversations').findOne({
      _id: convObjectId,
      studentUid,
      status: { $ne: 'removed' },
    })
    if (!existingConversation) {
      throw httpError('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND')
    }
  }

  const requestedMinutes = parseStudyDurationMinutes(messageText)
  let academicContext = await getStudentAcademicContext(database, studentUid, { now })
  const todayDate = dateInTimezone(now, academicContext.timezone)

  let todayPlan = await getLatestTodayPlan(database, studentUid, academicContext.timezone, now)
  if (intent === 'plan_generate' || (intent === 'plan_view' && (!todayPlan || todayPlan.date !== todayDate))) {
    todayPlan = await generateStudyPlan(
      database,
      studentUid,
      {
        planType: 'daily',
        startDate: todayDate,
        ...(requestedMinutes ? { availableMinutes: requestedMinutes } : {}),
      },
      { now },
    )
    academicContext = await getStudentAcademicContext(database, studentUid, { now })
  }

  const [backlog, progressOverview] = await Promise.all([
    getBacklogSummary(database, studentUid, { now }),
    getStudyProgressOverview(database, studentUid, { now }),
  ])

  const language = data.language || academicContext.preferences?.language || 'en-US'
  const { systemPrompt, messages } = buildJarvisAssistantPrompt({
    studentMessage: messageText,
    academicContext,
    todayPlan,
    backlog,
    progressOverview,
    history: existingConversation?.messages || [],
    language,
  })

  const aiProvider = options.aiProvider || getAiProvider()
  let replyText
  let aiMode = 'ollama'
  let aiAvailable = true
  let aiReason = null
  let modelName = aiProvider.getModelInfo().chatModel

  try {
    const aiResult = await aiProvider.generateResponse({
      systemPrompt,
      messages,
      temperature: 0.3,
      maxTokens: 512,
    })
    replyText = aiResult.text
    modelName = aiResult.model || modelName
  } catch (error) {
    if (!AI_FALLBACK_CODES.has(error?.code)) throw error
    aiMode = 'offline_fallback'
    aiAvailable = false
    aiReason = error.message
    replyText = buildIntentOfflineReply({
      intent,
      academicContext,
      todayPlan,
      backlog,
      progressOverview,
    })
  }

  const userEntry = {
    role: 'user',
    content: messageText,
    citations: [],
    metadata: { intent },
    createdAt: now,
  }
  const assistantEntry = {
    role: 'assistant',
    content: replyText,
    citations: [],
    metadata: { mode: aiMode, intent, model: aiAvailable ? modelName : null },
    createdAt: now,
  }

  const resolvedType = data.conversationType ||
    existingConversation?.conversationType ||
    (intent === 'backlog' ? 'backlog_assistance' : intent.startsWith('plan') ? 'study_planning' : 'general_assistant')

  let savedDoc
  if (existingConversation) {
    const nextMessages = [...(existingConversation.messages || []), userEntry, assistantEntry].slice(-60)
    savedDoc = await database.collection('aiConversations').findOneAndUpdate(
      { _id: existingConversation._id, studentUid, status: { $ne: 'removed' } },
      { $set: { messages: nextMessages, conversationType: resolvedType, updatedAt: now } },
      { returnDocument: 'after' },
    )
  } else {
    const newDoc = {
      studentUid,
      listingId: null,
      conversationType: resolvedType,
      title: buildConversationTitle(messageText),
      messages: [userEntry, assistantEntry],
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    const result = await database.collection('aiConversations').insertOne(newDoc)
    savedDoc = { _id: result.insertedId, ...newDoc }
  }

  return {
    conversation: publicConversation(savedDoc),
    reply: assistantEntry,
    aiMode,
    aiAvailable,
    aiReason,
    intent,
    studySnapshot: {
      todayPlan,
      backlog,
      progressOverview,
    },
  }
}
