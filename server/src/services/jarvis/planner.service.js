import { ObjectId } from 'mongodb'
import { parseObjectId, sanitizeInput, validatePagination } from '../../utils/validation.js'
import { getEligibleStudentEnrollments } from '../studentEnrollment.service.js'
import { httpError } from './errors.js'
import { addDays, dateInTimezone, validDateString } from './dateUtils.js'
import { getStudyPreferences } from './studyData.service.js'

export const PRIORITY_WEIGHTS = Object.freeze({
  examUrgency: 0.30,
  backlogSeverity: 0.25,
  topicWeakness: 0.20,
  deadlineUrgency: 0.15,
  revisionImportance: 0.10,
})

const PLAN_TYPES = ['daily', 'weekly', 'backlog_recovery']
const PLAN_ITEM_STATUSES = ['pending', 'completed', 'missed', 'paused']
const DEFAULT_ESTIMATED_MINUTES = 45
const MAX_PLANNING_DAYS = 28

function clamp(value) { return Math.max(0, Math.min(1, Number(value) || 0)) }
function key(value) { return String(value) }

export function parseEstimatedMinutes(duration) {
  if (Number.isInteger(duration) && duration > 0) return duration
  if (typeof duration !== 'string') return null
  const value = duration.trim().toLowerCase()
  const hours = value.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/)
  const minutes = value.match(/(\d+)\s*(?:m|min|mins|minute|minutes)\b/)
  const total = (hours ? Math.round(Number(hours[1]) * 60) : 0) + (minutes ? Number(minutes[1]) : 0)
  return total > 0 && total <= 600 ? total : null
}

function urgencyForDate(date, startDate) {
  if (!date) return 0
  const diff = Math.round((new Date(`${date}T00:00:00Z`) - new Date(`${startDate}T00:00:00Z`)) / 86400000)
  if (diff <= 0) return 1
  if (diff >= 30) return 0
  return clamp((30 - diff) / 30)
}

function taskScore({ examUrgency, backlogSeverity, topicWeakness, deadlineUrgency, revisionImportance }) {
  return Number((
    PRIORITY_WEIGHTS.examUrgency * clamp(examUrgency) +
    PRIORITY_WEIGHTS.backlogSeverity * clamp(backlogSeverity) +
    PRIORITY_WEIGHTS.topicWeakness * clamp(topicWeakness) +
    PRIORITY_WEIGHTS.deadlineUrgency * clamp(deadlineUrgency) +
    PRIORITY_WEIGHTS.revisionImportance * clamp(revisionImportance)
  ).toFixed(4))
}

function availabilityForDay(preferences) {
  const windowMinutes = (preferences.preferredWindows || []).reduce((sum, window) => {
    const [startHour, startMinute] = window.start.split(':').map(Number)
    const [endHour, endMinute] = window.end.split(':').map(Number)
    return sum + Math.max(0, (endHour * 60 + endMinute) - (startHour * 60 + startMinute))
  }, 0)
  return Math.max(0, Math.min(preferences.dailyAvailableMinutes, windowMinutes || preferences.dailyAvailableMinutes))
}

function buildScheduleSlots(preferences, totalMinutes) {
  const windows = preferences.preferredWindows?.length ? preferences.preferredWindows : [{ start: '18:00', end: '22:00' }]
  const slots = []
  let remaining = totalMinutes
  for (const window of windows) {
    const [hour, minute] = window.start.split(':').map(Number)
    const [endHour, endMinute] = window.end.split(':').map(Number)
    let cursor = hour * 60 + minute
    const end = endHour * 60 + endMinute
    while (remaining > 0 && cursor < end) {
      slots.push({ startMinutes: cursor, endMinutes: end })
      remaining -= end - cursor
      cursor = end
    }
    if (remaining <= 0) break
  }
  return slots
}

function timeLabel(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

async function loadPlanningData(database, studentUid) {
  const eligible = await getEligibleStudentEnrollments(database, studentUid)
  const listingIds = eligible.map((item) => item.listingId)
  if (!listingIds.length) return { eligible, listings: [], lessons: [], progress: [], assignments: [], submissions: [], tasks: [], weakTopics: [], preferences: await getStudyPreferences(database, studentUid), plans: [] }
  const [listings, lessons, progress, assignments, submissions, tasks, weakTopics, preferences, plans] = await Promise.all([
    database.collection('listings').find({ _id: { $in: listingIds } }, { projection: { name: 1 } }).toArray(),
    database.collection('courseLessons').find({ listingId: { $in: listingIds }, published: true, status: { $ne: 'removed' } }, { projection: { listingId: 1, title: 1, lessonNumber: 1, duration: 1 } }).toArray(),
    database.collection('studentLessonProgress').find({ studentUid, listingId: { $in: listingIds }, completed: true }, { projection: { lessonId: 1 } }).toArray(),
    database.collection('assignments').find({ listingId: { $in: listingIds }, status: 'active' }, { projection: { listingId: 1, title: 1, dueDate: 1 } }).toArray(),
    database.collection('assignmentSubmissions').find({ studentUid }, { projection: { assignmentId: 1 } }).toArray(),
    database.collection('studyTasks').find({ studentUid, status: { $nin: ['removed', 'completed'] } }).toArray(),
    database.collection('studentWeakTopics').find({ studentUid, status: 'active' }).toArray(),
    getStudyPreferences(database, studentUid),
    database.collection('studyPlans').find({ studentUid, status: 'active' }).toArray(),
  ])
  return { eligible, listings, lessons, progress, assignments, submissions, tasks, weakTopics, preferences, plans }
}

function buildCandidates(data, startDate) {
  const completedLessonIds = new Set(data.progress.map((item) => key(item.lessonId)))
  const submittedAssignmentIds = new Set(data.submissions.map((item) => key(item.assignmentId)))
  const names = new Map(data.listings.map((item) => [key(item._id), item.name || 'Course']))
  const lessonCounts = new Map()
  const incompleteCounts = new Map()
  for (const lesson of data.lessons) {
    const listingId = key(lesson.listingId)
    lessonCounts.set(listingId, (lessonCounts.get(listingId) || 0) + 1)
    if (!completedLessonIds.has(key(lesson._id))) incompleteCounts.set(listingId, (incompleteCounts.get(listingId) || 0) + 1)
  }
  const weaknessByListing = new Map()
  for (const topic of data.weakTopics) weaknessByListing.set(key(topic.listingId), Math.max(weaknessByListing.get(key(topic.listingId)) || 0, Number(topic.severity) || 0))
  const examUrgencyByListing = new Map()
  for (const milestone of data.preferences.examMilestones || []) {
    if (!milestone.listingId) continue
    const listingId = key(milestone.listingId)
    examUrgencyByListing.set(listingId, Math.max(examUrgencyByListing.get(listingId) || 0, urgencyForDate(milestone.date, startDate)))
  }
  const baseFactors = (listingId, revisionImportance = 0) => ({
    examUrgency: examUrgencyByListing.get(listingId) || 0,
    backlogSeverity: (incompleteCounts.get(listingId) || 0) / Math.max(1, lessonCounts.get(listingId) || 1),
    topicWeakness: weaknessByListing.get(listingId) || 0,
    revisionImportance,
  })
  const candidates = []
  for (const lesson of data.lessons) {
    if (completedLessonIds.has(key(lesson._id))) continue
    const listingId = key(lesson.listingId)
    const estimated = parseEstimatedMinutes(lesson.duration) || DEFAULT_ESTIMATED_MINUTES
    const factors = { ...baseFactors(listingId, 0.35), deadlineUrgency: 0 }
    candidates.push({ key: `lesson:${key(lesson._id)}`, source: 'lesson', listingId, lessonId: key(lesson._id), title: lesson.title || 'Untitled lesson', courseName: names.get(listingId) || 'Course', estimatedMinutes: estimated, durationEstimated: !parseEstimatedMinutes(lesson.duration), factors, priorityScore: taskScore(factors) })
  }
  for (const assignment of data.assignments) {
    if (submittedAssignmentIds.has(key(assignment._id))) continue
    const listingId = key(assignment.listingId)
    const factors = { ...baseFactors(listingId, 0.7), deadlineUrgency: urgencyForDate(assignment.dueDate, startDate) }
    candidates.push({ key: `assignment:${key(assignment._id)}`, source: 'assignment', listingId, assignmentId: key(assignment._id), title: assignment.title || 'Assignment', courseName: names.get(listingId) || 'Course', dueDate: assignment.dueDate || null, estimatedMinutes: DEFAULT_ESTIMATED_MINUTES, durationEstimated: true, factors, priorityScore: taskScore(factors) })
  }
  for (const task of data.tasks) {
    const listingId = task.listingId ? key(task.listingId) : null
    const factors = {
      ...(listingId ? baseFactors(listingId, task.taskType === 'revision' ? 1 : 0.4) : { examUrgency: 0, backlogSeverity: 0, topicWeakness: 0, revisionImportance: task.taskType === 'revision' ? 1 : 0.4 }),
      deadlineUrgency: urgencyForDate(task.dueDate, startDate),
    }
    candidates.push({ key: `task:${key(task._id)}`, source: 'study_task', sourceTaskId: key(task._id), listingId, lessonId: task.lessonId ? key(task.lessonId) : null, assignmentId: task.assignmentId ? key(task.assignmentId) : null, title: task.title, courseName: listingId ? names.get(listingId) || 'Course' : 'Personal study', dueDate: task.dueDate || null, estimatedMinutes: task.estimatedMinutes || DEFAULT_ESTIMATED_MINUTES, durationEstimated: !task.estimatedMinutes, factors, priorityScore: taskScore(factors) })
  }
  return candidates.sort((a, b) => b.priorityScore - a.priorityScore || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.title.localeCompare(b.title))
}

function addMissedCarryover(candidates, plans, startDate) {
  const currentKeys = new Set(candidates.map((item) => item.key))
  const carryovers = []
  for (const plan of plans) {
    if (!plan.date || plan.date >= startDate) continue
    for (const item of plan.tasks || []) {
      if (!['pending', 'missed'].includes(item.status) || currentKeys.has(item.key)) continue
      carryovers.push({ ...item, key: item.key, source: item.source || 'carryover', carryover: true, factors: item.factors || {}, priorityScore: Math.min(1, (Number(item.priorityScore) || 0) + 0.15) })
      currentKeys.add(item.key)
    }
  }
  return [...carryovers, ...candidates].sort((a, b) => b.priorityScore - a.priorityScore)
}

function createDayPlan(candidates, date, preferences) {
  const capacity = availabilityForDay(preferences)
  const slots = buildScheduleSlots(preferences, capacity)
  const tasks = []
  let used = 0
  let slotIndex = 0
  let cursor = slots[0]?.startMinutes || 0
  for (const candidate of candidates) {
    if (used + candidate.estimatedMinutes > capacity) continue
    while (slots[slotIndex] && cursor + candidate.estimatedMinutes > slots[slotIndex].endMinutes) {
      slotIndex += 1
      cursor = slots[slotIndex]?.startMinutes || 0
    }
    if (!slots[slotIndex]) break
    tasks.push({ ...candidate, plannedDate: date, startTime: timeLabel(cursor), endTime: timeLabel(cursor + candidate.estimatedMinutes), status: 'pending' })
    used += candidate.estimatedMinutes
    cursor += candidate.estimatedMinutes + preferences.breakMinutes
  }
  return { date, capacityMinutes: capacity, plannedMinutes: used, tasks }
}

function publicPlan(plan) {
  return {
    _id: plan._id,
    planType: plan.planType,
    date: plan.date,
    days: plan.days || [],
    status: plan.status,
    totalPlannedMinutes: plan.totalPlannedMinutes,
    remainingBacklogItems: Number.isInteger(plan.remainingBacklogItems) ? plan.remainingBacklogItems : null,
    preferencesSnapshot: plan.preferencesSnapshot,
    tasks: plan.tasks || [],
    generatedAt: plan.generatedAt,
    updatedAt: plan.updatedAt,
  }
}

export async function generateStudyPlan(database, studentUid, body = {}, options = {}) {
  const data = sanitizeInput(body, ['planType', 'startDate', 'days', 'availableMinutes'])
  const planType = data.planType || 'daily'
  if (!PLAN_TYPES.includes(planType) || planType === 'backlog_recovery') throw httpError('planType must be daily or weekly.', 400, 'INVALID_PLAN_TYPE')
  if (data.days !== undefined && (!Number.isInteger(data.days) || data.days < 1 || data.days > 7)) throw httpError('days must be a whole number from 1 to 7.', 400, 'INVALID_PLAN_DAYS')
  if (data.availableMinutes !== undefined && (!Number.isInteger(data.availableMinutes) || data.availableMinutes < 15 || data.availableMinutes > 720)) {
    throw httpError('availableMinutes must be a whole number from 15 to 720.', 400, 'INVALID_AVAILABLE_MINUTES')
  }
  const loaded = await loadPlanningData(database, studentUid)
  const effectivePreferences = data.availableMinutes !== undefined
    ? { ...loaded.preferences, dailyAvailableMinutes: data.availableMinutes }
    : loaded.preferences
  const startDate = data.startDate ? validDateString(data.startDate) : dateInTimezone(options.now instanceof Date ? options.now : new Date(), effectivePreferences.timezone)
  const dayCount = data.days || (planType === 'weekly' ? 7 : 1)
  const candidates = addMissedCarryover(buildCandidates(loaded, startDate), loaded.plans, startDate)
  const remaining = [...candidates]
  const days = []
  for (let day = 0; day < dayCount; day += 1) {
    const daily = createDayPlan(remaining, addDays(startDate, day), effectivePreferences)
    const selected = new Set(daily.tasks.map((task) => task.key))
    for (let index = remaining.length - 1; index >= 0; index -= 1) if (selected.has(remaining[index].key)) remaining.splice(index, 1)
    days.push(daily)
  }
  const now = options.now instanceof Date ? options.now : new Date()
  const plan = { studentUid, planType, date: startDate, days, tasks: days.flatMap((day) => day.tasks), totalPlannedMinutes: days.reduce((sum, day) => sum + day.plannedMinutes, 0), status: 'active', preferencesSnapshot: { timezone: effectivePreferences.timezone, dailyAvailableMinutes: effectivePreferences.dailyAvailableMinutes, breakMinutes: effectivePreferences.breakMinutes, preferredWindows: effectivePreferences.preferredWindows }, priorityWeights: PRIORITY_WEIGHTS, generatedAt: now, updatedAt: now }
  const existing = await database.collection('studyPlans').findOne({ studentUid, planType, date: startDate, status: 'active' })
  if (existing) {
    await database.collection('studyPlans').updateOne({ _id: existing._id, studentUid }, { $set: plan })
    return publicPlan({ _id: existing._id, ...plan })
  }
  const result = await database.collection('studyPlans').insertOne(plan)
  return publicPlan({ _id: result.insertedId, ...plan })
}

export async function listStudyPlans(database, studentUid, query = {}) {
  const { page, limit, skip } = validatePagination(query)
  const filter = { studentUid, status: { $ne: 'removed' } }
  if (query.planType) {
    if (!PLAN_TYPES.includes(query.planType)) throw httpError('Invalid planType.', 400, 'INVALID_PLAN_TYPE')
    filter.planType = query.planType
  }
  const [plans, total] = await Promise.all([
    database.collection('studyPlans').find(filter).sort({ date: -1, generatedAt: -1 }).skip(skip).limit(limit).toArray(),
    database.collection('studyPlans').countDocuments(filter),
  ])
  return { plans: plans.map(publicPlan), page, limit, total }
}

export async function updatePlannedTaskStatus(database, studentUid, planId, taskKey, body) {
  const data = sanitizeInput(body, ['status'])
  if (!PLAN_ITEM_STATUSES.includes(data.status)) throw httpError('Invalid planned task status.', 400, 'INVALID_PLAN_TASK_STATUS')
  const objectId = parseObjectId(planId, 'planId')
  const plan = await database.collection('studyPlans').findOne({ _id: objectId, studentUid, status: 'active' })
  if (!plan) throw httpError('Study plan not found.', 404, 'STUDY_PLAN_NOT_FOUND')
  const task = (plan.tasks || []).find((item) => item.key === taskKey)
  if (!task) throw httpError('Planned task not found.', 404, 'PLANNED_TASK_NOT_FOUND')
  task.status = data.status
  const now = new Date()
  await database.collection('studyPlans').updateOne({ _id: objectId, studentUid }, { $set: { tasks: plan.tasks, updatedAt: now } })
  if (task.source === 'study_task' && task.sourceTaskId && ['completed', 'missed', 'paused', 'pending'].includes(data.status)) {
    await database.collection('studyTasks').updateOne({ _id: new ObjectId(task.sourceTaskId), studentUid, status: { $ne: 'removed' } }, { $set: { status: data.status, updatedAt: now } })
  }
  return { planId: objectId, task }
}

export async function getBacklogSummary(database, studentUid, options = {}) {
  const loaded = await loadPlanningData(database, studentUid)
  const startDate = options.startDate || dateInTimezone(options.now instanceof Date ? options.now : new Date(), loaded.preferences.timezone)
  const candidates = addMissedCarryover(buildCandidates(loaded, startDate), loaded.plans, startDate)
  const knownMinutes = candidates.filter((item) => !item.durationEstimated).reduce((sum, item) => sum + item.estimatedMinutes, 0)
  const unknownDurationCount = candidates.filter((item) => item.durationEstimated).length
  const dailyCapacity = availabilityForDay(loaded.preferences)
  const daysRequired = unknownDurationCount || !dailyCapacity ? null : Math.ceil(knownMinutes / dailyCapacity)
  return { generatedAt: (options.now instanceof Date ? options.now : new Date()).toISOString(), timezone: loaded.preferences.timezone, totalItems: candidates.length, knownEstimatedMinutes: knownMinutes, unknownDurationCount, dailyAvailableMinutes: dailyCapacity, expectedClearanceDate: daysRequired ? addDays(startDate, Math.max(0, daysRequired - 1)) : null, expectedClearanceIsEstimate: Boolean(daysRequired), items: candidates }
}

export async function generateBacklogRecoveryPlan(database, studentUid, body = {}, options = {}) {
  const data = sanitizeInput(body, ['startDate', 'days'])
  if (!Number.isInteger(data.days) || data.days < 1 || data.days > MAX_PLANNING_DAYS) throw httpError(`days must be a whole number from 1 to ${MAX_PLANNING_DAYS}.`, 400, 'INVALID_RECOVERY_DAYS')
  const loaded = await loadPlanningData(database, studentUid)
  const startDate = data.startDate ? validDateString(data.startDate) : dateInTimezone(options.now instanceof Date ? options.now : new Date(), loaded.preferences.timezone)
  const remaining = addMissedCarryover(buildCandidates(loaded, startDate), loaded.plans, startDate)
  const days = []
  for (let day = 0; day < data.days; day += 1) {
    const daily = createDayPlan(remaining, addDays(startDate, day), loaded.preferences)
    const selected = new Set(daily.tasks.map((task) => task.key))
    for (let index = remaining.length - 1; index >= 0; index -= 1) if (selected.has(remaining[index].key)) remaining.splice(index, 1)
    days.push(daily)
  }
  const now = options.now instanceof Date ? options.now : new Date()
  const plan = { studentUid, planType: 'backlog_recovery', date: startDate, days, tasks: days.flatMap((day) => day.tasks), totalPlannedMinutes: days.reduce((sum, day) => sum + day.plannedMinutes, 0), remainingBacklogItems: remaining.length, status: 'active', preferencesSnapshot: { timezone: loaded.preferences.timezone, dailyAvailableMinutes: loaded.preferences.dailyAvailableMinutes, breakMinutes: loaded.preferences.breakMinutes, preferredWindows: loaded.preferences.preferredWindows }, priorityWeights: PRIORITY_WEIGHTS, generatedAt: now, updatedAt: now }
  const result = await database.collection('studyPlans').insertOne(plan)
  return publicPlan({ _id: result.insertedId, ...plan })
}
