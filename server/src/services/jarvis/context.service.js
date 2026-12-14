import { getEligibleStudentEnrollments } from '../studentEnrollment.service.js'
import { DEFAULT_STUDY_PREFERENCES, CONTEXT_LIMITS } from './studyConstants.js'

const STUDENT_PII_KEYS = new Set([
  'studentEmail',
  'studentName',
  'email',
  'phone',
  'stripeCheckoutSessionId',
  'stripePaymentId',
  'stripeSubscriptionId',
  'providerPaymentId',
  'providerTransactionId',
  'paymentId',
])

function omitPii(record) {
  if (!record || typeof record !== 'object') return record
  const copy = { ...record }
  for (const key of Object.keys(copy)) {
    if (STUDENT_PII_KEYS.has(key) || key.toLowerCase().includes('token')) delete copy[key]
  }
  return copy
}

function listingKey(value) {
  return String(value)
}

function isRemoved(doc) {
  return doc?.status === 'removed'
}

function isPastDue(dueDate, now = new Date()) {
  if (!dueDate) return false
  if (typeof dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return now.getTime() > new Date(`${dueDate}T23:59:59.999Z`).getTime()
  }
  return new Date(dueDate).getTime() < now.getTime()
}

export function computeListingLessonProgress(lessons, progressRecords) {
  const progressByLesson = new Map(progressRecords.map((record) => [String(record.lessonId), record]))
  const completedLessons = lessons.filter((lesson) => progressByLesson.get(String(lesson._id))?.completed).length
  const lastProgress = [...progressRecords]
    .filter((record) => record.lastViewedAt)
    .sort((first, second) => new Date(second.lastViewedAt) - new Date(first.lastViewedAt))[0]
  const lastViewedLesson = lastProgress
    ? lessons.find((lesson) => String(lesson._id) === String(lastProgress.lessonId))
    : null
  const currentLesson = (lastViewedLesson && !progressByLesson.get(String(lastViewedLesson._id))?.completed
    ? lastViewedLesson
    : lessons.find((lesson) => !progressByLesson.get(String(lesson._id))?.completed)) || lastViewedLesson || lessons[0]
  return {
    totalLessons: lessons.length,
    completedLessons,
    incompleteLessons: Math.max(0, lessons.length - completedLessons),
    progressPercent: lessons.length ? Math.round((completedLessons / lessons.length) * 100) : 0,
    lastViewedAt: lastProgress?.lastViewedAt || null,
    currentLesson: currentLesson ? { _id: String(currentLesson._id), title: currentLesson.title } : null,
  }
}

function publicLesson(lesson) {
  return {
    _id: String(lesson._id),
    listingId: listingKey(lesson.listingId),
    moduleId: lesson.moduleId ? String(lesson.moduleId) : null,
    title: lesson.title,
    lessonNumber: lesson.lessonNumber ?? null,
    duration: typeof lesson.duration === 'string' ? lesson.duration : '',
    published: lesson.published === true,
  }
}

function publicModule(module) {
  return {
    _id: String(module._id),
    listingId: listingKey(module.listingId),
    name: module.name,
    order: module.order ?? 0,
  }
}

/**
 * Read-only academic snapshot for JARVIS / study planners.
 * Always keyed by Firebase studentUid; never includes other students or payment secrets.
 */
export async function getStudentAcademicContext(database, studentUid, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const eligibleEnrollments = await getEligibleStudentEnrollments(database, studentUid)
  const enrollments = eligibleEnrollments.slice(0, CONTEXT_LIMITS.listings)
  const listingIds = enrollments.map((enrollment) => enrollment.listingId)

  if (!listingIds.length) {
    const preferences = await database.collection('studentStudyPreferences').findOne({ studentUid })
    return {
      generatedAt: now.toISOString(),
      timezone: preferences?.timezone || DEFAULT_STUDY_PREFERENCES.timezone,
      student: { uid: studentUid },
      preferences: publicPreferences(preferences),
      enrollments: [],
      curriculum: [],
      progress: [],
      assignments: [],
      liveSessions: [],
      attendance: [],
      studyTasks: [],
      studyPlans: [],
      studySessions: [],
      weakTopics: [],
      examMilestones: publicPreferences(preferences).examMilestones,
    }
  }

  const [
    listings,
    modules,
    lessons,
    lessonProgress,
    completions,
    assignments,
    submissions,
    liveSessions,
    attendanceRecords,
    preferences,
    studyTasks,
    studyPlans,
    studySessions,
    weakTopics,
  ] = await Promise.all([
    database.collection('listings').find(
      { _id: { $in: listingIds } },
      { projection: { name: 1, category: 1, days: 1, startTime: 1, endTime: 1, deliveryMode: 1, teacherName: 1, status: 1 } },
    ).toArray(),
    database.collection('courseModules').find({
      listingId: { $in: listingIds },
      status: { $ne: 'removed' },
    }, { projection: { listingId: 1, name: 1, order: 1 } }).sort({ order: 1 }).toArray(),
    database.collection('courseLessons').find({
      listingId: { $in: listingIds },
      published: true,
      status: { $ne: 'removed' },
    }, { projection: { listingId: 1, moduleId: 1, title: 1, lessonNumber: 1, duration: 1, published: 1 } }).sort({ lessonNumber: 1 }).toArray(),
    database.collection('studentLessonProgress').find({
      studentUid,
      listingId: { $in: listingIds },
    }).toArray(),
    database.collection('studentCourseCompletions').find({
      studentUid,
      listingId: { $in: listingIds },
    }).toArray(),
    database.collection('assignments').find({
      listingId: { $in: listingIds },
      status: 'active',
    }, { projection: { listingId: 1, title: 1, dueDate: 1, status: 1 } }).sort({ dueDate: 1 }).toArray(),
    database.collection('assignmentSubmissions').find(
      { studentUid },
      { projection: { assignmentId: 1, listingId: 1, submittedAt: 1 } },
    ).toArray(),
    database.collection('liveSessions').find({
      listingId: { $in: listingIds },
      status: { $nin: ['cancelled', 'removed'] },
    }, { projection: { listingId: 1, title: 1, scheduledAt: 1, status: 1, startedAt: 1, endedAt: 1 } }).sort({ scheduledAt: 1 }).toArray(),
    database.collection('sessionAttendance').find({
      studentUid,
      listingId: { $in: listingIds },
    }, { projection: { listingId: 1, sessionId: 1, status: 1, joinedAt: 1, durationMinutes: 1, createdAt: 1 } }).sort({ createdAt: -1 }).toArray(),
    database.collection('studentStudyPreferences').findOne({ studentUid }),
    database.collection('studyTasks').find({
      studentUid,
      status: { $ne: 'removed' },
    }).sort({ dueDate: 1 }).toArray(),
    database.collection('studyPlans').find({
      studentUid,
      status: { $ne: 'removed' },
    }).sort({ date: -1 }).toArray(),
    database.collection('studySessions').find({
      studentUid,
      status: { $ne: 'removed' },
    }).sort({ startedAt: -1 }).toArray(),
    database.collection('studentWeakTopics').find({
      studentUid,
      status: { $ne: 'removed' },
    }).sort({ severity: -1 }).toArray(),
  ])

  const eligibleListingKeys = new Set(listingIds.map(listingKey))
  const listingsById = new Map(listings.map((listing) => [listingKey(listing._id), listing]))
  // Keep the complete published-lesson set for the progress calculation. The
  // returned curriculum is intentionally capped for a compact JARVIS context,
  // but that presentation cap must never change the real completion percentage.
  const allLessonsByListing = new Map()
  const lessonsByListing = new Map()
  for (const lesson of lessons) {
    const key = listingKey(lesson.listingId)
    const allLessons = allLessonsByListing.get(key) || []
    allLessons.push(lesson)
    allLessonsByListing.set(key, allLessons)
    const bucket = lessonsByListing.get(key) || []
    if (bucket.length < CONTEXT_LIMITS.lessonsPerListing) bucket.push(lesson)
    lessonsByListing.set(key, bucket)
  }
  const modulesByListing = new Map()
  for (const module of modules) {
    if (isRemoved(module)) continue
    const key = listingKey(module.listingId)
    const bucket = modulesByListing.get(key) || []
    if (bucket.length < CONTEXT_LIMITS.modulesPerListing) bucket.push(module)
    modulesByListing.set(key, bucket)
  }
  const progressByListing = new Map()
  for (const record of lessonProgress) {
    if (!eligibleListingKeys.has(listingKey(record.listingId))) continue
    const key = listingKey(record.listingId)
    const bucket = progressByListing.get(key) || []
    bucket.push(record)
    progressByListing.set(key, bucket)
  }
  const completionByListing = new Map(
    completions.map((item) => [listingKey(item.listingId), item]),
  )
  const submissionsByAssignment = new Map(
    submissions.map((item) => [String(item.assignmentId), item]),
  )

  const publicEnrollments = enrollments.map((enrollment) => {
    const listing = listingsById.get(listingKey(enrollment.listingId))
    const safeEnrollment = omitPii(enrollment)
    return {
      listingId: listingKey(enrollment.listingId),
      name: listing?.name || safeEnrollment.name || '',
      category: listing?.category || safeEnrollment.category || '',
      days: listing?.days || safeEnrollment.days || [],
      startTime: listing?.startTime || safeEnrollment.startTime || '',
      endTime: listing?.endTime || safeEnrollment.endTime || '',
      deliveryMode: listing?.deliveryMode || safeEnrollment.deliveryMode || 'live',
      teacherName: listing?.teacherName || safeEnrollment.teacherName || '',
    }
  })

  const curriculum = publicEnrollments.map((enrollment) => ({
    listingId: enrollment.listingId,
    modules: (modulesByListing.get(enrollment.listingId) || []).map(publicModule),
    lessons: (lessonsByListing.get(enrollment.listingId) || []).map(publicLesson),
  }))

  const progress = publicEnrollments.map((enrollment) => {
    const listingLessons = allLessonsByListing.get(enrollment.listingId) || []
    const listingProgress = progressByListing.get(enrollment.listingId) || []
    const summary = computeListingLessonProgress(listingLessons, listingProgress)
    const completion = completionByListing.get(enrollment.listingId)
    return {
      listingId: enrollment.listingId,
      ...summary,
      courseCompletedAt: completion?.completedAt || null,
    }
  })

  const publicAssignments = assignments.slice(0, CONTEXT_LIMITS.assignments).map((assignment) => {
    const submission = submissionsByAssignment.get(String(assignment._id))
    return {
      _id: String(assignment._id),
      listingId: listingKey(assignment.listingId),
      title: assignment.title,
      dueDate: assignment.dueDate || null,
      submitted: Boolean(submission),
      overdue: !submission && isPastDue(assignment.dueDate, now),
    }
  })

  const publicLiveSessions = liveSessions.slice(0, CONTEXT_LIMITS.liveSessions).map((session) => ({
    _id: String(session._id),
    listingId: listingKey(session.listingId),
    title: session.title,
    scheduledAt: session.scheduledAt || null,
    status: session.status,
  }))

  const publicAttendance = attendanceRecords.slice(0, CONTEXT_LIMITS.attendanceRecords).map((record) => ({
    listingId: listingKey(record.listingId),
    sessionId: String(record.sessionId),
    status: record.status,
    date: record.joinedAt || record.createdAt || null,
    durationMinutes: Number(record.durationMinutes) || 0,
  }))

  const scopedTasks = studyTasks
    .filter((task) => !task.listingId || eligibleListingKeys.has(listingKey(task.listingId)))
    .slice(0, CONTEXT_LIMITS.studyTasks)
    .map((task) => ({
      _id: String(task._id),
      listingId: task.listingId ? listingKey(task.listingId) : null,
      lessonId: task.lessonId ? String(task.lessonId) : null,
      assignmentId: task.assignmentId ? String(task.assignmentId) : null,
      title: task.title,
      taskType: task.taskType,
      status: task.status,
      priorityScore: Number(task.priorityScore) || 0,
      dueDate: task.dueDate || null,
      estimatedMinutes: task.estimatedMinutes ?? null,
    }))

  const publicPlans = studyPlans.slice(0, CONTEXT_LIMITS.studyPlans).map((plan) => ({
    _id: String(plan._id),
    date: plan.date,
    planType: plan.planType,
    status: plan.status,
    plannedMinutes: plan.plannedMinutes ?? null,
  }))

  const publicSessions = studySessions.slice(0, CONTEXT_LIMITS.studySessions).map((session) => ({
    _id: String(session._id),
    listingId: session.listingId ? listingKey(session.listingId) : null,
    lessonId: session.lessonId ? String(session.lessonId) : null,
    taskId: session.taskId ? String(session.taskId) : null,
    plannedMinutes: session.plannedMinutes ?? null,
    status: session.status,
    startedAt: session.startedAt || null,
    endedAt: session.endedAt || null,
    actualMinutes: session.actualMinutes ?? null,
  }))

  const publicWeakTopics = weakTopics
    .filter((topic) => !topic.listingId || eligibleListingKeys.has(listingKey(topic.listingId)))
    .slice(0, CONTEXT_LIMITS.weakTopics)
    .map((topic) => ({
      _id: String(topic._id),
      listingId: listingKey(topic.listingId),
      topic: topic.topic,
      evidenceSource: topic.evidenceSource,
      severity: Number(topic.severity) || 0,
    }))

  const publicPrefs = publicPreferences(preferences)

  return {
    generatedAt: now.toISOString(),
    timezone: publicPrefs.timezone,
    student: { uid: studentUid },
    preferences: publicPrefs,
    enrollments: publicEnrollments,
    curriculum,
    progress,
    assignments: publicAssignments,
    liveSessions: publicLiveSessions,
    attendance: publicAttendance,
    studyTasks: scopedTasks,
    studyPlans: publicPlans,
    studySessions: publicSessions,
    weakTopics: publicWeakTopics,
    examMilestones: publicPrefs.examMilestones,
  }
}

function publicPreferences(doc) {
  const source = doc || {}
  return {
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
    examMilestones: Array.isArray(source.examMilestones)
      ? source.examMilestones.slice(0, CONTEXT_LIMITS.examMilestones)
      : [],
    language: source.language || DEFAULT_STUDY_PREFERENCES.language,
    reminderEnabled: source.reminderEnabled !== false,
  }
}
