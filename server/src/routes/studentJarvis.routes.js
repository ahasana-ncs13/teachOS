import { Router } from 'express'
import { getDatabase } from '../db.js'
import { writeAuditLog } from '../services/audit.service.js'
import { getAiProvider } from '../services/ai/aiProvider.js'
import {
  chatWithJarvis,
  deleteJarvisConversation,
  getJarvisConversation,
  getJarvisSummary,
  listJarvisConversations,
} from '../services/jarvis/assistant.service.js'
import { getStudentAcademicContext } from '../services/jarvis/context.service.js'
import {
  generateBacklogRecoveryPlan,
  generateStudyPlan,
  getBacklogSummary,
  listStudyPlans,
  updatePlannedTaskStatus,
} from '../services/jarvis/planner.service.js'
import {
  getCourseStudyProgress,
  getStudyProgressOverview,
  getWeeklyStudyActivity,
} from '../services/jarvis/progress.service.js'
import {
  cancelStudySession,
  completeStudySession,
  getActiveStudySession,
  listStudySessionHistory,
  pauseStudySession,
  resumeStudySession,
  startStudySession,
} from '../services/jarvis/sessions.service.js'
import {
  createStudyTask,
  createWeakTopic,
  getStudyPreferences,
  listStudyTasks,
  listWeakTopics,
  softDeleteStudyTask,
  softDeleteWeakTopic,
  updateStudyTask,
  updateWeakTopic,
  upsertStudyPreferences,
} from '../services/jarvis/studyData.service.js'

export const studentJarvisRouter = Router()

studentJarvisRouter.get('/student/academic-context', async (req, res, next) => {
  try {
    if (Object.keys(req.query || {}).length) {
      return res.status(400).json({ message: 'No filters are accepted.', code: 'INVALID_CONTEXT_FILTER' })
    }
    const context = await getStudentAcademicContext(getDatabase(), req.authUid)
    res.json({ context })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/study-preferences', async (req, res, next) => {
  try {
    if (Object.keys(req.query || {}).length) {
      return res.status(400).json({ message: 'No filters are accepted.', code: 'INVALID_PREFERENCE_FILTER' })
    }
    const preferences = await getStudyPreferences(getDatabase(), req.authUid)
    res.json({ preferences })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.put('/student/study-preferences', async (req, res, next) => {
  try {
    const preferences = await upsertStudyPreferences(getDatabase(), req.authUid, req.body)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.study_preferences_updated',
      targetType: 'studentStudyPreferences',
      targetId: req.authUid,
      meta: { fields: Object.keys(req.body || {}) },
    })
    res.json({ preferences })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/study-plans', async (req, res, next) => {
  try {
    const allowed = new Set(['page', 'limit', 'planType'])
    if (Object.keys(req.query || {}).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unknown query parameter.', code: 'UNKNOWN_FIELD' })
    }
    res.json(await listStudyPlans(getDatabase(), req.authUid, req.query))
  } catch (error) { next(error) }
})

studentJarvisRouter.post('/student/study-plans/generate', async (req, res, next) => {
  try {
    const plan = await generateStudyPlan(getDatabase(), req.authUid, req.body)
    await writeAuditLog({ actorUid: req.authUid, actorRole: req.user.role, action: 'jarvis.study_plan_generated', targetType: 'studyPlan', targetId: plan._id, meta: { planType: plan.planType, date: plan.date, taskCount: plan.tasks.length } })
    res.status(201).json({ plan })
  } catch (error) { next(error) }
})

studentJarvisRouter.patch('/student/study-plans/:planId/tasks/:taskKey', async (req, res, next) => {
  try {
    const result = await updatePlannedTaskStatus(getDatabase(), req.authUid, req.params.planId, decodeURIComponent(req.params.taskKey), req.body)
    await writeAuditLog({ actorUid: req.authUid, actorRole: req.user.role, action: 'jarvis.planned_task_status_updated', targetType: 'studyPlan', targetId: result.planId, meta: { taskKey: result.task.key, status: result.task.status } })
    res.json(result)
  } catch (error) { next(error) }
})

studentJarvisRouter.get('/student/backlog', async (req, res, next) => {
  try {
    if (Object.keys(req.query || {}).length) return res.status(400).json({ message: 'No filters are accepted.', code: 'INVALID_BACKLOG_FILTER' })
    res.json({ backlog: await getBacklogSummary(getDatabase(), req.authUid) })
  } catch (error) { next(error) }
})

studentJarvisRouter.post('/student/backlog/recovery-plan', async (req, res, next) => {
  try {
    const plan = await generateBacklogRecoveryPlan(getDatabase(), req.authUid, req.body)
    await writeAuditLog({ actorUid: req.authUid, actorRole: req.user.role, action: 'jarvis.backlog_recovery_plan_generated', targetType: 'studyPlan', targetId: plan._id, meta: { date: plan.date, taskCount: plan.tasks.length, remainingBacklogItems: plan.remainingBacklogItems } })
    res.status(201).json({ plan })
  } catch (error) { next(error) }
})

studentJarvisRouter.get('/student/study-tasks', async (req, res, next) => {
  try {
    const allowed = new Set(['page', 'limit', 'status', 'listingId'])
    if (Object.keys(req.query || {}).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unknown query parameter.', code: 'UNKNOWN_FIELD' })
    }
    const result = await listStudyTasks(getDatabase(), req.authUid, req.query)
    res.json(result)
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.post('/student/study-tasks', async (req, res, next) => {
  try {
    const task = await createStudyTask(getDatabase(), req.authUid, req.body)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.study_task_created',
      targetType: 'studyTask',
      targetId: task._id,
      meta: { listingId: task.listingId, taskType: task.taskType },
    })
    res.status(201).json({ task })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.patch('/student/study-tasks/:taskId', async (req, res, next) => {
  try {
    const task = await updateStudyTask(getDatabase(), req.authUid, req.params.taskId, req.body)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.study_task_updated',
      targetType: 'studyTask',
      targetId: task._id,
      meta: { status: task.status },
    })
    res.json({ task })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.delete('/student/study-tasks/:taskId', async (req, res, next) => {
  try {
    const result = await softDeleteStudyTask(getDatabase(), req.authUid, req.params.taskId)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.study_task_removed',
      targetType: 'studyTask',
      targetId: result._id,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/weak-topics', async (req, res, next) => {
  try {
    const allowed = new Set(['page', 'limit', 'listingId'])
    if (Object.keys(req.query || {}).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unknown query parameter.', code: 'UNKNOWN_FIELD' })
    }
    const result = await listWeakTopics(getDatabase(), req.authUid, req.query)
    res.json(result)
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.post('/student/weak-topics', async (req, res, next) => {
  try {
    const weakTopic = await createWeakTopic(getDatabase(), req.authUid, req.body)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.weak_topic_created',
      targetType: 'studentWeakTopic',
      targetId: weakTopic._id,
      meta: { listingId: weakTopic.listingId },
    })
    res.status(201).json({ weakTopic })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.patch('/student/weak-topics/:topicId', async (req, res, next) => {
  try {
    const weakTopic = await updateWeakTopic(getDatabase(), req.authUid, req.params.topicId, req.body)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.weak_topic_updated',
      targetType: 'studentWeakTopic',
      targetId: weakTopic._id,
    })
    res.json({ weakTopic })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.delete('/student/weak-topics/:topicId', async (req, res, next) => {
  try {
    const result = await softDeleteWeakTopic(getDatabase(), req.authUid, req.params.topicId)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.weak_topic_removed',
      targetType: 'studentWeakTopic',
      targetId: result._id,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/study-sessions/active', async (req, res, next) => {
  try {
    if (Object.keys(req.query || {}).length) {
      return res.status(400).json({ message: 'No filters are accepted.', code: 'UNKNOWN_FIELD' })
    }
    const session = await getActiveStudySession(getDatabase(), req.authUid)
    res.json({ session })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/study-sessions/history', async (req, res, next) => {
  try {
    const allowed = new Set(['page', 'limit', 'status', 'listingId'])
    if (Object.keys(req.query || {}).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unknown query parameter.', code: 'UNKNOWN_FIELD' })
    }
    res.json(await listStudySessionHistory(getDatabase(), req.authUid, req.query))
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.post('/student/study-sessions/start', async (req, res, next) => {
  try {
    const session = await startStudySession(getDatabase(), req.authUid, req.body)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.study_session_started',
      targetType: 'studySession',
      targetId: session._id,
      meta: {
        listingId: session.listingId ? String(session.listingId) : null,
        lessonId: session.lessonId ? String(session.lessonId) : null,
        taskId: session.taskId ? String(session.taskId) : null,
        plannedMinutes: session.plannedMinutes,
      },
    })
    res.status(201).json({ session })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.patch('/student/study-sessions/:sessionId/pause', async (req, res, next) => {
  try {
    if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
      return res.status(400).json({ message: 'No request body fields are accepted on pause.', code: 'UNKNOWN_FIELD' })
    }
    const session = await pauseStudySession(getDatabase(), req.authUid, req.params.sessionId)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.study_session_paused',
      targetType: 'studySession',
      targetId: session._id,
      meta: { actualSeconds: session.actualSeconds },
    })
    res.json({ session })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.patch('/student/study-sessions/:sessionId/resume', async (req, res, next) => {
  try {
    if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
      return res.status(400).json({ message: 'No request body fields are accepted on resume.', code: 'UNKNOWN_FIELD' })
    }
    const session = await resumeStudySession(getDatabase(), req.authUid, req.params.sessionId)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.study_session_resumed',
      targetType: 'studySession',
      targetId: session._id,
    })
    res.json({ session })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.patch('/student/study-sessions/:sessionId/complete', async (req, res, next) => {
  try {
    const session = await completeStudySession(getDatabase(), req.authUid, req.params.sessionId, req.body)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.study_session_completed',
      targetType: 'studySession',
      targetId: session._id,
      meta: { actualMinutes: session.actualMinutes, actualSeconds: session.actualSeconds },
    })
    res.json({ session })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.patch('/student/study-sessions/:sessionId/cancel', async (req, res, next) => {
  try {
    const session = await cancelStudySession(getDatabase(), req.authUid, req.params.sessionId, req.body)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.study_session_cancelled',
      targetType: 'studySession',
      targetId: session._id,
    })
    res.json({ session })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/study-progress/overview', async (req, res, next) => {
  try {
    if (Object.keys(req.query || {}).length) {
      return res.status(400).json({ message: 'No filters are accepted.', code: 'UNKNOWN_FIELD' })
    }
    const overview = await getStudyProgressOverview(getDatabase(), req.authUid)
    res.json({ overview })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/study-progress/courses', async (req, res, next) => {
  try {
    if (Object.keys(req.query || {}).length) {
      return res.status(400).json({ message: 'No filters are accepted.', code: 'UNKNOWN_FIELD' })
    }
    res.json(await getCourseStudyProgress(getDatabase(), req.authUid))
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/study-progress/weekly', async (req, res, next) => {
  try {
    const allowed = new Set(['days', 'endDate'])
    if (Object.keys(req.query || {}).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unknown query parameter.', code: 'UNKNOWN_FIELD' })
    }
    res.json(await getWeeklyStudyActivity(getDatabase(), req.authUid, req.query))
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/jarvis/health', async (req, res, next) => {
  try {
    if (Object.keys(req.query || {}).length) {
      return res.status(400).json({ message: 'No filters are accepted.', code: 'UNKNOWN_FIELD' })
    }
    const ai = await getAiProvider().checkHealth()
    res.json({
      ai: {
        available: ai.available,
        status: ai.status,
        provider: ai.provider,
        chatModel: ai.chatModel,
        embeddingModel: ai.embeddingModel,
        chatModelAvailable: ai.chatModelAvailable,
        embeddingModelAvailable: ai.embeddingModelAvailable,
        reason: ai.reason,
      },
    })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/jarvis/summary', async (req, res, next) => {
  try {
    if (Object.keys(req.query || {}).length) {
      return res.status(400).json({ message: 'No filters are accepted.', code: 'UNKNOWN_FIELD' })
    }
    res.json({ summary: await getJarvisSummary(getDatabase(), req.authUid) })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.post('/student/jarvis/chat', async (req, res, next) => {
  try {
    const result = await chatWithJarvis(getDatabase(), req.authUid, req.body)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.chat_message_sent',
      targetType: 'aiConversation',
      targetId: result.conversation._id,
      meta: {
        conversationType: result.conversation.conversationType,
        intent: result.intent,
        aiMode: result.aiMode,
        messageLength: typeof req.body?.message === 'string' ? req.body.message.trim().length : 0,
      },
    })
    res.status(201).json(result)
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/jarvis/conversations', async (req, res, next) => {
  try {
    const allowed = new Set(['page', 'limit', 'conversationType'])
    if (Object.keys(req.query || {}).some((key) => !allowed.has(key))) {
      return res.status(400).json({ message: 'Unknown query parameter.', code: 'UNKNOWN_FIELD' })
    }
    res.json(await listJarvisConversations(getDatabase(), req.authUid, req.query))
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.get('/student/jarvis/conversations/:conversationId', async (req, res, next) => {
  try {
    res.json({ conversation: await getJarvisConversation(getDatabase(), req.authUid, req.params.conversationId) })
  } catch (error) {
    next(error)
  }
})

studentJarvisRouter.delete('/student/jarvis/conversations/:conversationId', async (req, res, next) => {
  try {
    const result = await deleteJarvisConversation(getDatabase(), req.authUid, req.params.conversationId)
    await writeAuditLog({
      actorUid: req.authUid,
      actorRole: req.user.role,
      action: 'jarvis.conversation_removed',
      targetType: 'aiConversation',
      targetId: result._id,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})
