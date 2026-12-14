import { parseObjectId, sanitizeInput, validatePagination, validateSchema } from '../../utils/validation.js'
import { getEligibleStudentEnrollments } from '../studentEnrollment.service.js'
import { httpError } from './errors.js'
import {
  DATE_PATTERN,
  DEFAULT_STUDY_PREFERENCES,
  STUDY_LANGUAGES,
  STUDY_TASK_STATUSES,
  STUDY_TASK_TYPES,
  TIME_PATTERN,
  WEAK_TOPIC_EVIDENCE,
} from './studyConstants.js'

const PREFERENCE_FIELDS = [
  'timezone',
  'dailyAvailableMinutes',
  'breakMinutes',
  'preferredWindows',
  'examMilestones',
  'language',
  'reminderEnabled',
]

const TASK_CREATE_FIELDS = [
  'title',
  'taskType',
  'listingId',
  'lessonId',
  'assignmentId',
  'dueDate',
  'estimatedMinutes',
  'notes',
]

const TASK_UPDATE_FIELDS = ['title', 'taskType', 'status', 'dueDate', 'estimatedMinutes', 'notes', 'priorityScore']
const WEAK_TOPIC_CREATE_FIELDS = ['listingId', 'topic', 'evidenceSource', 'severity', 'notes']
const WEAK_TOPIC_UPDATE_FIELDS = ['topic', 'evidenceSource', 'severity', 'notes']

function isValidTimeZone(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 64) return false
  try {
    Intl.DateTimeFormat('en-US', { timeZone: value.trim() })
    return true
  } catch {
    return false
  }
}

function assertEligibleListing(eligible, listingId) {
  const match = eligible.find((enrollment) => String(enrollment.listingId) === String(listingId))
  if (!match) {
    throw httpError('You can only attach study records to a course you are enrolled in.', 403, 'COURSE_ENROLLMENT_REQUIRED')
  }
  return match
}

export function publicStudyPreferences(doc, studentUid) {
  const source = doc || {}
  return {
    studentUid,
    timezone: source.timezone || DEFAULT_STUDY_PREFERENCES.timezone,
    dailyAvailableMinutes: Number.isFinite(source.dailyAvailableMinutes)
      ? source.dailyAvailableMinutes
      : DEFAULT_STUDY_PREFERENCES.dailyAvailableMinutes,
    breakMinutes: Number.isFinite(source.breakMinutes)
      ? source.breakMinutes
      : DEFAULT_STUDY_PREFERENCES.breakMinutes,
    preferredWindows: Array.isArray(source.preferredWindows) && source.preferredWindows.length
      ? source.preferredWindows
      : DEFAULT_STUDY_PREFERENCES.preferredWindows,
    examMilestones: Array.isArray(source.examMilestones) ? source.examMilestones : [],
    language: source.language || DEFAULT_STUDY_PREFERENCES.language,
    reminderEnabled: source.reminderEnabled !== false,
    updatedAt: source.updatedAt || null,
  }
}

export async function getStudyPreferences(database, studentUid) {
  const doc = await database.collection('studentStudyPreferences').findOne({ studentUid })
  return publicStudyPreferences(doc, studentUid)
}

function normalizePreferredWindows(windows) {
  if (!Array.isArray(windows) || windows.length === 0 || windows.length > 6) {
    throw httpError('Provide 1–6 preferred study windows.', 400, 'INVALID_STUDY_WINDOWS')
  }
  return windows.map((window, index) => {
    if (!window || typeof window !== 'object' || Array.isArray(window)) {
      throw httpError(`Study window ${index + 1} is invalid.`, 400, 'INVALID_STUDY_WINDOWS')
    }
    const allowed = new Set(['start', 'end'])
    for (const key of Object.keys(window)) {
      if (!allowed.has(key)) {
        throw httpError(`Unknown field '${key}' is not allowed on study windows.`, 400, 'UNKNOWN_FIELD')
      }
    }
    const start = typeof window.start === 'string' ? window.start.trim() : ''
    const end = typeof window.end === 'string' ? window.end.trim() : ''
    if (!TIME_PATTERN.test(start) || !TIME_PATTERN.test(end) || end <= start) {
      throw httpError('Each study window needs a valid start and later end time (HH:mm).', 400, 'INVALID_STUDY_WINDOWS')
    }
    return { start, end }
  })
}

function normalizeExamMilestones(milestones, eligible) {
  if (milestones === undefined) return undefined
  if (!Array.isArray(milestones) || milestones.length > 20) {
    throw httpError('Provide at most 20 exam dates or milestones.', 400, 'INVALID_EXAM_MILESTONES')
  }
  const eligibleIds = new Set(eligible.map((item) => String(item.listingId)))
  return milestones.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw httpError(`Milestone ${index + 1} is invalid.`, 400, 'INVALID_EXAM_MILESTONES')
    }
    const allowed = new Set(['title', 'date', 'listingId'])
    for (const key of Object.keys(item)) {
      if (!allowed.has(key)) {
        throw httpError(`Unknown field '${key}' is not allowed on exam milestones.`, 400, 'UNKNOWN_FIELD')
      }
    }
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    const date = typeof item.date === 'string' ? item.date.trim() : ''
    if (!title || title.length > 120 || !DATE_PATTERN.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
      throw httpError('Each milestone needs a title and a valid YYYY-MM-DD date.', 400, 'INVALID_EXAM_MILESTONES')
    }
    let listingId = null
    if (item.listingId) {
      listingId = parseObjectId(item.listingId, 'listingId')
      if (!eligibleIds.has(String(listingId))) {
        throw httpError('Exam dates can only be linked to an enrolled course.', 403, 'COURSE_ENROLLMENT_REQUIRED')
      }
    }
    return { title, date, listingId }
  })
}

export async function upsertStudyPreferences(database, studentUid, body) {
  const data = sanitizeInput(body || {}, PREFERENCE_FIELDS)
  if (data.timezone !== undefined && !isValidTimeZone(data.timezone)) {
    throw httpError('Provide a valid IANA timezone (default Asia/Dhaka).', 400, 'INVALID_TIMEZONE')
  }
  if (data.dailyAvailableMinutes !== undefined && (
    !Number.isInteger(data.dailyAvailableMinutes) || data.dailyAvailableMinutes < 0 || data.dailyAvailableMinutes > 720
  )) {
    throw httpError('Daily available minutes must be a whole number from 0 to 720.', 400, 'INVALID_DAILY_MINUTES')
  }
  if (data.breakMinutes !== undefined && (
    !Number.isInteger(data.breakMinutes) || data.breakMinutes < 0 || data.breakMinutes > 60
  )) {
    throw httpError('Break minutes must be a whole number from 0 to 60.', 400, 'INVALID_BREAK_MINUTES')
  }
  if (data.language !== undefined && !STUDY_LANGUAGES.includes(data.language)) {
    throw httpError(`Language must be one of: ${STUDY_LANGUAGES.join(', ')}.`, 400, 'INVALID_LANGUAGE')
  }
  if (data.reminderEnabled !== undefined && typeof data.reminderEnabled !== 'boolean') {
    throw httpError('reminderEnabled must be a boolean.', 400, 'INVALID_TYPE')
  }

  const eligible = await getEligibleStudentEnrollments(database, studentUid)
  const updates = {}
  if (data.timezone !== undefined) updates.timezone = data.timezone.trim()
  if (data.dailyAvailableMinutes !== undefined) updates.dailyAvailableMinutes = data.dailyAvailableMinutes
  if (data.breakMinutes !== undefined) updates.breakMinutes = data.breakMinutes
  if (data.language !== undefined) updates.language = data.language
  if (data.reminderEnabled !== undefined) updates.reminderEnabled = data.reminderEnabled
  if (data.preferredWindows !== undefined) updates.preferredWindows = normalizePreferredWindows(data.preferredWindows)
  if (data.examMilestones !== undefined) updates.examMilestones = normalizeExamMilestones(data.examMilestones, eligible)

  if (!Object.keys(updates).length) {
    throw httpError('Provide at least one preference field to update.', 400, 'EMPTY_BODY')
  }

  const now = new Date()
  await database.collection('studentStudyPreferences').updateOne(
    { studentUid },
    {
      $set: { ...updates, studentUid, updatedAt: now },
      $setOnInsert: { createdAt: now, status: 'active' },
    },
    { upsert: true },
  )
  return getStudyPreferences(database, studentUid)
}

async function requireEligibleCourseResources(database, studentUid, { listingId, lessonId, assignmentId }) {
  const eligible = await getEligibleStudentEnrollments(database, studentUid)
  const listingObjectId = listingId ? parseObjectId(listingId, 'listingId') : null
  if (listingObjectId) assertEligibleListing(eligible, listingObjectId)

  if (lessonId) {
    if (!listingObjectId) throw httpError('A listingId is required when linking a lesson.', 400, 'LISTING_REQUIRED')
    const lesson = await database.collection('courseLessons').findOne({
      _id: parseObjectId(lessonId, 'lessonId'),
      listingId: listingObjectId,
      published: true,
      status: { $ne: 'removed' },
    }, { projection: { _id: 1 } })
    if (!lesson) throw httpError('Published lesson not found in this course.', 404, 'LESSON_NOT_FOUND')
  }

  if (assignmentId) {
    if (!listingObjectId) throw httpError('A listingId is required when linking an assignment.', 400, 'LISTING_REQUIRED')
    const assignment = await database.collection('assignments').findOne({
      _id: parseObjectId(assignmentId, 'assignmentId'),
      listingId: listingObjectId,
      status: 'active',
    }, { projection: { _id: 1 } })
    if (!assignment) throw httpError('Active assignment not found in this course.', 404, 'ASSIGNMENT_NOT_FOUND')
  }

  return { listingObjectId, eligible }
}

function publicTask(task) {
  if (!task) return null
  return {
    _id: task._id,
    studentUid: task.studentUid,
    listingId: task.listingId || null,
    lessonId: task.lessonId || null,
    assignmentId: task.assignmentId || null,
    title: task.title,
    taskType: task.taskType,
    status: task.status,
    priorityScore: Number(task.priorityScore) || 0,
    dueDate: task.dueDate || null,
    estimatedMinutes: task.estimatedMinutes ?? null,
    notes: task.notes || '',
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

export async function listStudyTasks(database, studentUid, query = {}) {
  const { page, limit, skip } = validatePagination(query)
  const filter = { studentUid, status: { $ne: 'removed' } }
  if (query.status) {
    if (!STUDY_TASK_STATUSES.includes(query.status)) {
      throw httpError('Invalid task status filter.', 400, 'INVALID_ENUM')
    }
    filter.status = query.status
  }
  if (query.listingId) {
    filter.listingId = parseObjectId(query.listingId, 'listingId')
    const eligible = await getEligibleStudentEnrollments(database, studentUid)
    assertEligibleListing(eligible, filter.listingId)
  }

  const collection = database.collection('studyTasks')
  const [items, total] = await Promise.all([
    collection.find(filter).sort({ dueDate: 1, createdAt: -1 }).skip(skip).limit(limit).toArray(),
    collection.countDocuments(filter),
  ])
  return { tasks: items.map(publicTask), page, limit, total }
}

export async function createStudyTask(database, studentUid, body) {
  const data = sanitizeInput(body || {}, TASK_CREATE_FIELDS)
  validateSchema(data, {
    title: { required: true, type: 'string', min: 1, max: 200 },
    taskType: { required: true, type: 'string', enum: STUDY_TASK_TYPES },
    listingId: { required: false, type: 'string', min: 24, max: 24 },
    lessonId: { required: false, type: 'string', min: 24, max: 24 },
    assignmentId: { required: false, type: 'string', min: 24, max: 24 },
    dueDate: { required: false, type: 'string' },
    notes: { required: false, type: 'string', max: 1000 },
  })
  if (data.taskType !== 'custom' && !data.listingId) {
    throw httpError('Non-custom study tasks must include a listingId.', 400, 'LISTING_REQUIRED')
  }
  if (data.dueDate && (!DATE_PATTERN.test(data.dueDate) || Number.isNaN(Date.parse(`${data.dueDate}T00:00:00Z`)))) {
    throw httpError('dueDate must be YYYY-MM-DD.', 400, 'INVALID_DUE_DATE')
  }
  if (data.estimatedMinutes !== undefined && (
    !Number.isInteger(data.estimatedMinutes) || data.estimatedMinutes < 1 || data.estimatedMinutes > 600
  )) {
    throw httpError('estimatedMinutes must be a whole number from 1 to 600.', 400, 'INVALID_ESTIMATED_MINUTES')
  }

  const { listingObjectId } = await requireEligibleCourseResources(database, studentUid, data)
  const now = new Date()
  const task = {
    studentUid,
    listingId: listingObjectId,
    lessonId: data.lessonId ? parseObjectId(data.lessonId, 'lessonId') : null,
    assignmentId: data.assignmentId ? parseObjectId(data.assignmentId, 'assignmentId') : null,
    title: data.title.trim(),
    taskType: data.taskType,
    status: 'pending',
    priorityScore: 0,
    dueDate: data.dueDate || null,
    estimatedMinutes: data.estimatedMinutes ?? null,
    notes: data.notes?.trim() || '',
    createdAt: now,
    updatedAt: now,
  }
  const result = await database.collection('studyTasks').insertOne(task)
  return publicTask({ _id: result.insertedId, ...task })
}

export async function updateStudyTask(database, studentUid, taskId, body) {
  const objectId = parseObjectId(taskId, 'taskId')
  const data = sanitizeInput(body || {}, TASK_UPDATE_FIELDS)
  if (!Object.keys(data).length) throw httpError('Provide at least one field to update.', 400, 'EMPTY_BODY')
  if (data.title !== undefined) {
    validateSchema({ title: data.title }, { title: { required: true, type: 'string', min: 1, max: 200 } })
  }
  if (data.taskType !== undefined && !STUDY_TASK_TYPES.includes(data.taskType)) {
    throw httpError('Invalid task type.', 400, 'INVALID_ENUM')
  }
  if (data.status !== undefined && !STUDY_TASK_STATUSES.includes(data.status)) {
    throw httpError('Invalid task status.', 400, 'INVALID_ENUM')
  }
  if (data.dueDate !== undefined && data.dueDate !== null && (
    typeof data.dueDate !== 'string' || !DATE_PATTERN.test(data.dueDate)
  )) {
    throw httpError('dueDate must be YYYY-MM-DD.', 400, 'INVALID_DUE_DATE')
  }
  if (data.estimatedMinutes !== undefined && data.estimatedMinutes !== null && (
    !Number.isInteger(data.estimatedMinutes) || data.estimatedMinutes < 1 || data.estimatedMinutes > 600
  )) {
    throw httpError('estimatedMinutes must be a whole number from 1 to 600.', 400, 'INVALID_ESTIMATED_MINUTES')
  }
  if (data.priorityScore !== undefined && (
    typeof data.priorityScore !== 'number' || data.priorityScore < 0 || data.priorityScore > 1
  )) {
    throw httpError('priorityScore must be a number between 0 and 1.', 400, 'INVALID_PRIORITY_SCORE')
  }
  if (data.notes !== undefined && (typeof data.notes !== 'string' || data.notes.length > 1000)) {
    throw httpError('notes must be 1,000 characters or fewer.', 400, 'MAX_LENGTH')
  }

  const updates = { updatedAt: new Date() }
  if (data.title !== undefined) updates.title = data.title.trim()
  if (data.taskType !== undefined) updates.taskType = data.taskType
  if (data.status !== undefined) updates.status = data.status
  if (data.dueDate !== undefined) updates.dueDate = data.dueDate
  if (data.estimatedMinutes !== undefined) updates.estimatedMinutes = data.estimatedMinutes
  if (data.priorityScore !== undefined) updates.priorityScore = data.priorityScore
  if (data.notes !== undefined) updates.notes = data.notes.trim()

  const result = await database.collection('studyTasks').findOneAndUpdate(
    { _id: objectId, studentUid, status: { $ne: 'removed' } },
    { $set: updates },
    { returnDocument: 'after' },
  )
  if (!result) throw httpError('Study task not found.', 404, 'STUDY_TASK_NOT_FOUND')
  return publicTask(result)
}

export async function softDeleteStudyTask(database, studentUid, taskId) {
  const objectId = parseObjectId(taskId, 'taskId')
  const now = new Date()
  const result = await database.collection('studyTasks').findOneAndUpdate(
    { _id: objectId, studentUid, status: { $ne: 'removed' } },
    { $set: { status: 'removed', removedAt: now, removedBy: studentUid, updatedAt: now } },
    { returnDocument: 'after' },
  )
  if (!result) throw httpError('Study task not found.', 404, 'STUDY_TASK_NOT_FOUND')
  return { removed: true, _id: result._id }
}

function publicWeakTopic(doc) {
  if (!doc) return null
  return {
    _id: doc._id,
    studentUid: doc.studentUid,
    listingId: doc.listingId,
    topic: doc.topic,
    evidenceSource: doc.evidenceSource,
    severity: Number(doc.severity) || 0,
    notes: doc.notes || '',
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }
}

export async function listWeakTopics(database, studentUid, query = {}) {
  const { page, limit, skip } = validatePagination(query)
  const filter = { studentUid, status: { $ne: 'removed' } }
  if (query.listingId) {
    filter.listingId = parseObjectId(query.listingId, 'listingId')
    const eligible = await getEligibleStudentEnrollments(database, studentUid)
    assertEligibleListing(eligible, filter.listingId)
  }
  const collection = database.collection('studentWeakTopics')
  const [items, total] = await Promise.all([
    collection.find(filter).sort({ severity: -1, updatedAt: -1 }).skip(skip).limit(limit).toArray(),
    collection.countDocuments(filter),
  ])
  return { weakTopics: items.map(publicWeakTopic), page, limit, total }
}

export async function createWeakTopic(database, studentUid, body) {
  const data = sanitizeInput(body || {}, WEAK_TOPIC_CREATE_FIELDS)
  validateSchema(data, {
    listingId: { required: true, type: 'string', min: 24, max: 24 },
    topic: { required: true, type: 'string', min: 1, max: 160 },
    evidenceSource: { required: true, type: 'string', enum: WEAK_TOPIC_EVIDENCE },
    notes: { required: false, type: 'string', max: 1000 },
  })
  if (typeof data.severity !== 'number' || data.severity < 0 || data.severity > 1) {
    throw httpError('severity must be a number between 0 and 1.', 400, 'INVALID_SEVERITY')
  }
  const { listingObjectId } = await requireEligibleCourseResources(database, studentUid, { listingId: data.listingId })
  const now = new Date()
  const doc = {
    studentUid,
    listingId: listingObjectId,
    topic: data.topic.trim(),
    evidenceSource: data.evidenceSource,
    severity: data.severity,
    notes: data.notes?.trim() || '',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  }
  const result = await database.collection('studentWeakTopics').insertOne(doc)
  return publicWeakTopic({ _id: result.insertedId, ...doc })
}

export async function updateWeakTopic(database, studentUid, topicId, body) {
  const objectId = parseObjectId(topicId, 'topicId')
  const data = sanitizeInput(body || {}, WEAK_TOPIC_UPDATE_FIELDS)
  if (!Object.keys(data).length) throw httpError('Provide at least one field to update.', 400, 'EMPTY_BODY')
  if (data.topic !== undefined) {
    validateSchema({ topic: data.topic }, { topic: { required: true, type: 'string', min: 1, max: 160 } })
  }
  if (data.evidenceSource !== undefined && !WEAK_TOPIC_EVIDENCE.includes(data.evidenceSource)) {
    throw httpError('Invalid evidenceSource.', 400, 'INVALID_ENUM')
  }
  if (data.severity !== undefined && (typeof data.severity !== 'number' || data.severity < 0 || data.severity > 1)) {
    throw httpError('severity must be a number between 0 and 1.', 400, 'INVALID_SEVERITY')
  }
  if (data.notes !== undefined && (typeof data.notes !== 'string' || data.notes.length > 1000)) {
    throw httpError('notes must be 1,000 characters or fewer.', 400, 'MAX_LENGTH')
  }
  const updates = { updatedAt: new Date() }
  if (data.topic !== undefined) updates.topic = data.topic.trim()
  if (data.evidenceSource !== undefined) updates.evidenceSource = data.evidenceSource
  if (data.severity !== undefined) updates.severity = data.severity
  if (data.notes !== undefined) updates.notes = data.notes.trim()
  const result = await database.collection('studentWeakTopics').findOneAndUpdate(
    { _id: objectId, studentUid, status: { $ne: 'removed' } },
    { $set: updates },
    { returnDocument: 'after' },
  )
  if (!result) throw httpError('Weak topic not found.', 404, 'WEAK_TOPIC_NOT_FOUND')
  return publicWeakTopic(result)
}

export async function softDeleteWeakTopic(database, studentUid, topicId) {
  const objectId = parseObjectId(topicId, 'topicId')
  const now = new Date()
  const result = await database.collection('studentWeakTopics').findOneAndUpdate(
    { _id: objectId, studentUid, status: { $ne: 'removed' } },
    { $set: { status: 'removed', removedAt: now, removedBy: studentUid, updatedAt: now } },
    { returnDocument: 'after' },
  )
  if (!result) throw httpError('Weak topic not found.', 404, 'WEAK_TOPIC_NOT_FOUND')
  return { removed: true, _id: result._id }
}
