import { parseObjectId, sanitizeInput, validatePagination } from '../../utils/validation.js'
import { getEligibleStudentEnrollments } from '../studentEnrollment.service.js'
import { httpError } from './errors.js'
import { ACTIVE_STUDY_SESSION_STATUSES, STUDY_SESSION_STATUSES } from './studyConstants.js'

const START_FIELDS = ['listingId', 'lessonId', 'taskId', 'planId', 'plannedMinutes', 'notes']
const COMPLETE_FIELDS = ['notes', 'markTaskCompleted']
const CANCEL_FIELDS = ['notes']

function currentTime(options) {
  return options?.now instanceof Date ? options.now : new Date()
}

function computeElapsedMs(session, now = new Date()) {
  const baseMs = Math.max(0, Number(session?.accumulatedActiveMs) || 0)
  if (session?.status === 'active') {
    const anchor = session.lastResumedAt || session.startedAt
    if (anchor) {
      return baseMs + Math.max(0, now.getTime() - new Date(anchor).getTime())
    }
  }
  return baseMs
}

function publicSession(session, now = new Date()) {
  if (!session) return null
  const isOngoing = ACTIVE_STUDY_SESSION_STATUSES.includes(session.status)
  const elapsedMs = isOngoing
    ? computeElapsedMs(session, now)
    : Math.max(0, Number(session.accumulatedActiveMs) || 0)
  const elapsedSeconds = Math.max(0, Math.round(elapsedMs / 1000))
  const elapsedMinutes = Math.max(0, Number((elapsedMs / 60000).toFixed(2)))

  return {
    _id: session._id,
    studentUid: session.studentUid,
    listingId: session.listingId || null,
    lessonId: session.lessonId || null,
    taskId: session.taskId || null,
    planId: session.planId || null,
    courseName: session.courseName || '',
    lessonTitle: session.lessonTitle || '',
    plannedMinutes: session.plannedMinutes ?? null,
    actualMinutes: session.status === 'cancelled'
      ? 0
      : (session.status === 'completed' ? Number(session.actualMinutes) || 0 : elapsedMinutes),
    actualSeconds: session.status === 'cancelled'
      ? 0
      : (session.status === 'completed' ? Number(session.actualSeconds) || 0 : elapsedSeconds),
    status: session.status,
    startedAt: session.startedAt,
    pausedAt: session.pausedAt || null,
    lastResumedAt: session.lastResumedAt || null,
    endedAt: session.endedAt || null,
    notes: session.notes || '',
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  }
}

function validateOptionalNotes(notes) {
  if (notes === undefined) return undefined
  if (typeof notes !== 'string' || notes.length > 1000) {
    throw httpError('notes must be 1,000 characters or fewer.', 400, 'MAX_LENGTH')
  }
  return notes.trim()
}

async function resolveSessionReferences(database, studentUid, data) {
  const eligible = await getEligibleStudentEnrollments(database, studentUid)
  let listingObjectId = data.listingId ? parseObjectId(data.listingId, 'listingId') : null
  const lessonObjectId = data.lessonId ? parseObjectId(data.lessonId, 'lessonId') : null
  const taskObjectId = data.taskId ? parseObjectId(data.taskId, 'taskId') : null
  const planObjectId = data.planId ? parseObjectId(data.planId, 'planId') : null

  let taskDoc = null
  if (taskObjectId) {
    taskDoc = await database.collection('studyTasks').findOne({
      _id: taskObjectId,
      studentUid,
      status: { $ne: 'removed' },
    })
    if (!taskDoc) {
      throw httpError('Study task not found.', 404, 'STUDY_TASK_NOT_FOUND')
    }
    if (taskDoc.listingId) {
      if (listingObjectId && String(listingObjectId) !== String(taskDoc.listingId)) {
        throw httpError('listingId does not match the linked study task.', 400, 'LISTING_TASK_MISMATCH')
      }
      listingObjectId = taskDoc.listingId
    }
  }

  let courseName = ''
  if (listingObjectId) {
    const enrollment = eligible.find((item) => String(item.listingId) === String(listingObjectId))
    if (!enrollment) {
      throw httpError('You can only log study sessions for courses you are enrolled in.', 403, 'COURSE_ENROLLMENT_REQUIRED')
    }
    const listing = await database.collection('listings').findOne(
      { _id: listingObjectId, status: { $ne: 'removed' } },
      { projection: { name: 1 } },
    )
    courseName = listing?.name || enrollment.name || ''
  }

  let lessonTitle = ''
  if (lessonObjectId) {
    if (!listingObjectId) {
      throw httpError('A listingId is required when starting a session for a lesson.', 400, 'LISTING_REQUIRED')
    }
    const lesson = await database.collection('courseLessons').findOne({
      _id: lessonObjectId,
      listingId: listingObjectId,
      published: true,
      status: { $ne: 'removed' },
    }, { projection: { title: 1 } })
    if (!lesson) {
      throw httpError('Published lesson not found in this course.', 404, 'LESSON_NOT_FOUND')
    }
    lessonTitle = lesson.title || ''
  }

  if (planObjectId) {
    const plan = await database.collection('studyPlans').findOne(
      { _id: planObjectId, studentUid, status: 'active' },
      { projection: { _id: 1 } },
    )
    if (!plan) {
      throw httpError('Study plan not found.', 404, 'STUDY_PLAN_NOT_FOUND')
    }
  }

  return {
    listingObjectId,
    lessonObjectId,
    taskObjectId,
    planObjectId,
    taskDoc,
    courseName,
    lessonTitle,
  }
}

export async function getActiveStudySession(database, studentUid, options = {}) {
  const now = currentTime(options)
  const session = await database.collection('studySessions').findOne({
    studentUid,
    status: { $in: ACTIVE_STUDY_SESSION_STATUSES },
  })
  return publicSession(session, now)
}

export async function listStudySessionHistory(database, studentUid, query = {}, options = {}) {
  const now = currentTime(options)
  const { page, limit, skip } = validatePagination(query)
  const filter = { studentUid, status: { $ne: 'removed' } }

  if (query.status) {
    if (!STUDY_SESSION_STATUSES.includes(query.status)) {
      throw httpError('Invalid study session status filter.', 400, 'INVALID_ENUM')
    }
    filter.status = query.status
  }

  if (query.listingId) {
    filter.listingId = parseObjectId(query.listingId, 'listingId')
  }

  const collection = database.collection('studySessions')
  const [sessions, total] = await Promise.all([
    collection.find(filter).sort({ startedAt: -1 }).skip(skip).limit(limit).toArray(),
    collection.countDocuments(filter),
  ])

  return {
    sessions: sessions.map((session) => publicSession(session, now)),
    page,
    limit,
    total,
  }
}

export async function startStudySession(database, studentUid, body = {}, options = {}) {
  const data = sanitizeInput(body || {}, START_FIELDS)
  if (data.plannedMinutes !== undefined && (
    !Number.isInteger(data.plannedMinutes) || data.plannedMinutes < 1 || data.plannedMinutes > 600
  )) {
    throw httpError('plannedMinutes must be a whole number from 1 to 600.', 400, 'INVALID_PLANNED_MINUTES')
  }
  const notes = validateOptionalNotes(data.notes)

  const refs = await resolveSessionReferences(database, studentUid, data)
  const existing = await database.collection('studySessions').findOne({
    studentUid,
    status: { $in: ACTIVE_STUDY_SESSION_STATUSES },
  })
  if (existing) {
    throw httpError(
      'You already have an active or paused study session. Complete or cancel it before starting another.',
      409,
      'ACTIVE_SESSION_EXISTS',
    )
  }

  const now = currentTime(options)
  const session = {
    studentUid,
    listingId: refs.listingObjectId,
    lessonId: refs.lessonObjectId,
    taskId: refs.taskObjectId,
    planId: refs.planObjectId,
    courseName: refs.courseName,
    lessonTitle: refs.lessonTitle,
    plannedMinutes: data.plannedMinutes ?? refs.taskDoc?.estimatedMinutes ?? null,
    actualMinutes: 0,
    actualSeconds: 0,
    accumulatedActiveMs: 0,
    status: 'active',
    startedAt: now,
    lastResumedAt: now,
    pausedAt: null,
    endedAt: null,
    notes: notes ?? '',
    createdAt: now,
    updatedAt: now,
  }

  let insertedId
  try {
    const result = await database.collection('studySessions').insertOne(session)
    insertedId = result.insertedId
  } catch (error) {
    if (error.code === 11000) {
      throw httpError(
        'You already have an active or paused study session. Complete or cancel it before starting another.',
        409,
        'ACTIVE_SESSION_EXISTS',
      )
    }
    throw error
  }

  if (refs.taskObjectId && ['pending', 'paused'].includes(refs.taskDoc?.status)) {
    await database.collection('studyTasks').updateOne(
      { _id: refs.taskObjectId, studentUid, status: { $in: ['pending', 'paused'] } },
      { $set: { status: 'in_progress', updatedAt: now } },
    )
  }

  return publicSession({ _id: insertedId, ...session }, now)
}

export async function pauseStudySession(database, studentUid, sessionId, options = {}) {
  const objectId = parseObjectId(sessionId, 'sessionId')
  const now = currentTime(options)
  const sessions = database.collection('studySessions')
  const existing = await sessions.findOne({ _id: objectId, studentUid, status: { $ne: 'removed' } })
  if (!existing) throw httpError('Study session not found.', 404, 'STUDY_SESSION_NOT_FOUND')
  if (existing.status !== 'active') {
    throw httpError('Only an active study session can be paused.', 409, 'INVALID_SESSION_TRANSITION')
  }

  const totalMs = computeElapsedMs(existing, now)
  const actualSeconds = Math.max(0, Math.round(totalMs / 1000))
  const actualMinutes = Math.max(0, Number((totalMs / 60000).toFixed(2)))

  const updated = await sessions.findOneAndUpdate(
    { _id: objectId, studentUid, status: 'active' },
    {
      $set: {
        status: 'paused',
        accumulatedActiveMs: totalMs,
        actualSeconds,
        actualMinutes,
        lastResumedAt: null,
        pausedAt: now,
        updatedAt: now,
      },
    },
    { returnDocument: 'after' },
  )
  if (!updated) throw httpError('Study session state changed concurrently.', 409, 'INVALID_SESSION_TRANSITION')
  return publicSession(updated, now)
}

export async function resumeStudySession(database, studentUid, sessionId, options = {}) {
  const objectId = parseObjectId(sessionId, 'sessionId')
  const now = currentTime(options)
  const sessions = database.collection('studySessions')
  const existing = await sessions.findOne({ _id: objectId, studentUid, status: { $ne: 'removed' } })
  if (!existing) throw httpError('Study session not found.', 404, 'STUDY_SESSION_NOT_FOUND')
  if (existing.status !== 'paused') {
    throw httpError('Only a paused study session can be resumed.', 409, 'INVALID_SESSION_TRANSITION')
  }

  const updated = await sessions.findOneAndUpdate(
    { _id: objectId, studentUid, status: 'paused' },
    {
      $set: {
        status: 'active',
        lastResumedAt: now,
        pausedAt: null,
        updatedAt: now,
      },
    },
    { returnDocument: 'after' },
  )
  if (!updated) throw httpError('Study session state changed concurrently.', 409, 'INVALID_SESSION_TRANSITION')
  return publicSession(updated, now)
}

export async function completeStudySession(database, studentUid, sessionId, body = {}, options = {}) {
  const objectId = parseObjectId(sessionId, 'sessionId')
  const data = sanitizeInput(body || {}, COMPLETE_FIELDS)
  const notes = validateOptionalNotes(data.notes)
  if (data.markTaskCompleted !== undefined && typeof data.markTaskCompleted !== 'boolean') {
    throw httpError('markTaskCompleted must be a boolean.', 400, 'INVALID_TYPE')
  }

  const now = currentTime(options)
  const sessions = database.collection('studySessions')
  const existing = await sessions.findOne({ _id: objectId, studentUid, status: { $ne: 'removed' } })
  if (!existing) throw httpError('Study session not found.', 404, 'STUDY_SESSION_NOT_FOUND')
  if (!ACTIVE_STUDY_SESSION_STATUSES.includes(existing.status)) {
    throw httpError('This study session has already been finalized.', 409, 'SESSION_ALREADY_FINALIZED')
  }

  const totalMs = computeElapsedMs(existing, now)
  const actualSeconds = Math.max(0, Math.round(totalMs / 1000))
  const actualMinutes = Math.max(0, Number((totalMs / 60000).toFixed(2)))

  const updates = {
    status: 'completed',
    accumulatedActiveMs: totalMs,
    actualSeconds,
    actualMinutes,
    lastResumedAt: null,
    pausedAt: null,
    endedAt: now,
    updatedAt: now,
  }
  if (notes !== undefined) updates.notes = notes

  const updated = await sessions.findOneAndUpdate(
    { _id: objectId, studentUid, status: { $in: ACTIVE_STUDY_SESSION_STATUSES } },
    { $set: updates },
    { returnDocument: 'after' },
  )
  if (!updated) throw httpError('This study session has already been finalized.', 409, 'SESSION_ALREADY_FINALIZED')

  if (data.markTaskCompleted === true && updated.taskId) {
    await database.collection('studyTasks').updateOne(
      { _id: updated.taskId, studentUid, status: { $ne: 'removed' } },
      { $set: { status: 'completed', completedAt: now, updatedAt: now } },
    )
  }

  return publicSession(updated, now)
}

export async function cancelStudySession(database, studentUid, sessionId, body = {}, options = {}) {
  const objectId = parseObjectId(sessionId, 'sessionId')
  const data = sanitizeInput(body || {}, CANCEL_FIELDS)
  const notes = validateOptionalNotes(data.notes)

  const now = currentTime(options)
  const sessions = database.collection('studySessions')
  const existing = await sessions.findOne({ _id: objectId, studentUid, status: { $ne: 'removed' } })
  if (!existing) throw httpError('Study session not found.', 404, 'STUDY_SESSION_NOT_FOUND')
  if (!ACTIVE_STUDY_SESSION_STATUSES.includes(existing.status)) {
    throw httpError('This study session has already been finalized.', 409, 'SESSION_ALREADY_FINALIZED')
  }

  const updates = {
    status: 'cancelled',
    actualSeconds: 0,
    actualMinutes: 0,
    lastResumedAt: null,
    pausedAt: null,
    endedAt: now,
    updatedAt: now,
  }
  if (notes !== undefined) updates.notes = notes

  const updated = await sessions.findOneAndUpdate(
    { _id: objectId, studentUid, status: { $in: ACTIVE_STUDY_SESSION_STATUSES } },
    { $set: updates },
    { returnDocument: 'after' },
  )
  if (!updated) throw httpError('This study session has already been finalized.', 409, 'SESSION_ALREADY_FINALIZED')

  return publicSession(updated, now)
}
