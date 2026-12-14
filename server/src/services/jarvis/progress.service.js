import { getEligibleStudentEnrollments } from '../studentEnrollment.service.js'
import { computeListingLessonProgress } from './context.service.js'
import { addDays, dateInTimezone, validDateString, weekdayShortLabel } from './dateUtils.js'
import { httpError } from './errors.js'
import { getStudyPreferences } from './studyData.service.js'

function roundMinutes(value) {
  return Number((Number(value) || 0).toFixed(2))
}

function isPastDue(dueDate, now = new Date()) {
  if (!dueDate) return false
  if (typeof dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return now.getTime() > new Date(`${dueDate}T23:59:59.999Z`).getTime()
  }
  return new Date(dueDate).getTime() < now.getTime()
}

function sessionCalendarDate(session, timezone) {
  const stamp = session.endedAt || session.startedAt || session.createdAt
  if (!stamp) return null
  return dateInTimezone(new Date(stamp), timezone)
}

export function computeStudyStreaks(studyDatesSet, todayDate) {
  if (!studyDatesSet.size) {
    return { currentStreakDays: 0, longestStreakDays: 0, lastStudiedDate: null }
  }

  const sortedDates = [...studyDatesSet].sort()
  const lastStudiedDate = sortedDates[sortedDates.length - 1]

  let longestStreakDays = 0
  let run = 0
  let previous = null
  for (const dateStr of sortedDates) {
    if (previous && addDays(previous, 1) === dateStr) {
      run += 1
    } else {
      run = 1
    }
    if (run > longestStreakDays) longestStreakDays = run
    previous = dateStr
  }

  let currentStreakDays = 0
  const yesterday = addDays(todayDate, -1)
  let cursor = studyDatesSet.has(todayDate)
    ? todayDate
    : (studyDatesSet.has(yesterday) ? yesterday : null)

  while (cursor && studyDatesSet.has(cursor)) {
    currentStreakDays += 1
    cursor = addDays(cursor, -1)
  }

  return { currentStreakDays, longestStreakDays, lastStudiedDate }
}

async function loadProgressInputs(database, studentUid) {
  const [eligible, preferences, completedSessions, studyTasks, weakTopics] = await Promise.all([
    getEligibleStudentEnrollments(database, studentUid),
    getStudyPreferences(database, studentUid),
    database.collection('studySessions').find({
      studentUid,
      status: 'completed',
    }).sort({ startedAt: -1 }).toArray(),
    database.collection('studyTasks').find({
      studentUid,
      status: { $ne: 'removed' },
    }).toArray(),
    database.collection('studentWeakTopics').find({
      studentUid,
      status: 'active',
    }).sort({ severity: -1, updatedAt: -1 }).toArray(),
  ])

  const listingIds = eligible.map((item) => item.listingId)
  if (!listingIds.length) {
    return {
      eligible,
      preferences,
      completedSessions,
      studyTasks,
      weakTopics,
      listings: [],
      lessons: [],
      lessonProgress: [],
      completions: [],
      assignments: [],
      submissions: [],
    }
  }

  const [listings, lessons, lessonProgress, completions, assignments, submissions] = await Promise.all([
    database.collection('listings').find(
      { _id: { $in: listingIds } },
      { projection: { name: 1, category: 1, deliveryMode: 1 } },
    ).toArray(),
    database.collection('courseLessons').find(
      { listingId: { $in: listingIds }, published: true, status: { $ne: 'removed' } },
      { projection: { listingId: 1, title: 1, lessonNumber: 1, duration: 1 } },
    ).sort({ lessonNumber: 1 }).toArray(),
    database.collection('studentLessonProgress').find({
      studentUid,
      listingId: { $in: listingIds },
    }).toArray(),
    database.collection('studentCourseCompletions').find({
      studentUid,
      listingId: { $in: listingIds },
    }).toArray(),
    database.collection('assignments').find(
      { listingId: { $in: listingIds }, status: 'active' },
      { projection: { listingId: 1, title: 1, dueDate: 1 } },
    ).toArray(),
    database.collection('assignmentSubmissions').find(
      { studentUid },
      { projection: { assignmentId: 1 } },
    ).toArray(),
  ])

  return {
    eligible,
    preferences,
    completedSessions,
    studyTasks,
    weakTopics,
    listings,
    lessons,
    lessonProgress,
    completions,
    assignments,
    submissions,
  }
}

function buildCourseSummaries(data, now) {
  const listingsById = new Map(data.listings.map((item) => [String(item._id), item]))
  const lessonsByListing = new Map()
  for (const lesson of data.lessons) {
    const key = String(lesson.listingId)
    const list = lessonsByListing.get(key) || []
    list.push(lesson)
    lessonsByListing.set(key, list)
  }

  const progressByListing = new Map()
  for (const record of data.lessonProgress) {
    const key = String(record.listingId)
    const list = progressByListing.get(key) || []
    list.push(record)
    progressByListing.set(key, list)
  }

  const completionByListing = new Map(data.completions.map((item) => [String(item.listingId), item]))
  const submittedIds = new Set(data.submissions.map((item) => String(item.assignmentId)))

  const assignmentsByListing = new Map()
  for (const assignment of data.assignments) {
    if (submittedIds.has(String(assignment._id))) continue
    const key = String(assignment.listingId)
    const entry = assignmentsByListing.get(key) || { pending: 0, overdue: 0 }
    entry.pending += 1
    if (isPastDue(assignment.dueDate, now)) entry.overdue += 1
    assignmentsByListing.set(key, entry)
  }

  const sessionsByListing = new Map()
  for (const session of data.completedSessions) {
    if (!session.listingId) continue
    const key = String(session.listingId)
    const entry = sessionsByListing.get(key) || { count: 0, actualMinutes: 0, plannedMinutes: 0, lastStudiedAt: null }
    entry.count += 1
    entry.actualMinutes += Number(session.actualMinutes) || 0
    entry.plannedMinutes += Number(session.plannedMinutes) || 0
    const stamp = session.endedAt || session.startedAt
    if (stamp && (!entry.lastStudiedAt || new Date(stamp) > new Date(entry.lastStudiedAt))) {
      entry.lastStudiedAt = stamp
    }
    sessionsByListing.set(key, entry)
  }

  const weakByListing = new Map()
  for (const topic of data.weakTopics) {
    const key = String(topic.listingId)
    const list = weakByListing.get(key) || []
    list.push({
      _id: String(topic._id),
      topic: topic.topic,
      evidenceSource: topic.evidenceSource,
      severity: Number(topic.severity) || 0,
    })
    weakByListing.set(key, list)
  }

  return data.eligible.map((enrollment) => {
    const key = String(enrollment.listingId)
    const listing = listingsById.get(key)
    const lessonSummary = computeListingLessonProgress(
      lessonsByListing.get(key) || [],
      progressByListing.get(key) || [],
    )
    const completion = completionByListing.get(key)
    const sessionStats = sessionsByListing.get(key) || { count: 0, actualMinutes: 0, plannedMinutes: 0, lastStudiedAt: null }
    const assignmentStats = assignmentsByListing.get(key) || { pending: 0, overdue: 0 }

    return {
      listingId: key,
      courseName: listing?.name || enrollment.name || 'Course',
      category: listing?.category || enrollment.category || '',
      deliveryMode: listing?.deliveryMode || enrollment.deliveryMode || 'live',
      ...lessonSummary,
      courseCompletedAt: completion?.completedAt || null,
      completedStudySessions: sessionStats.count,
      actualStudyMinutes: roundMinutes(sessionStats.actualMinutes),
      plannedStudyMinutes: roundMinutes(sessionStats.plannedMinutes),
      lastStudiedAt: sessionStats.lastStudiedAt,
      pendingAssignments: assignmentStats.pending,
      overdueAssignments: assignmentStats.overdue,
      weakTopics: weakByListing.get(key) || [],
    }
  })
}

export async function getStudyProgressOverview(database, studentUid, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const data = await loadProgressInputs(database, studentUid)
  const timezone = data.preferences.timezone
  const todayDate = dateInTimezone(now, timezone)
  const weekStartDate = addDays(todayDate, -6)
  const monthStartDate = addDays(todayDate, -29)

  const courseSummaries = buildCourseSummaries(data, now)
  const totalLessons = courseSummaries.reduce((sum, item) => sum + item.totalLessons, 0)
  const completedLessons = courseSummaries.reduce((sum, item) => sum + item.completedLessons, 0)
  const incompleteLessons = courseSummaries.reduce((sum, item) => sum + item.incompleteLessons, 0)
  const overallProgressPercent = totalLessons ? Math.round((completedLessons / totalLessons) * 100) : 0
  const averageCourseProgressPercent = courseSummaries.length
    ? Math.round(courseSummaries.reduce((sum, item) => sum + item.progressPercent, 0) / courseSummaries.length)
    : 0
  const completedCourses = courseSummaries.filter((item) => item.courseCompletedAt).length

  let totalActualMinutes = 0
  let totalPlannedMinutes = 0
  let todayActualMinutes = 0
  let weeklyActualMinutes = 0
  const studyDatesSet = new Set()
  const last7Dates = new Set()
  const last30Dates = new Set()

  for (const session of data.completedSessions) {
    const minutes = Number(session.actualMinutes) || 0
    const planned = Number(session.plannedMinutes) || 0
    totalActualMinutes += minutes
    totalPlannedMinutes += planned
    const dateStr = sessionCalendarDate(session, timezone)
    if (!dateStr) continue
    studyDatesSet.add(dateStr)
    if (dateStr === todayDate) todayActualMinutes += minutes
    if (dateStr >= weekStartDate && dateStr <= todayDate) {
      weeklyActualMinutes += minutes
      last7Dates.add(dateStr)
    }
    if (dateStr >= monthStartDate && dateStr <= todayDate) {
      last30Dates.add(dateStr)
    }
  }

  const streakStats = computeStudyStreaks(studyDatesSet, todayDate)
  const eligibleKeys = new Set(data.eligible.map((item) => String(item.listingId)))
  const scopedTasks = data.studyTasks.filter((task) => !task.listingId || eligibleKeys.has(String(task.listingId)))
  const pendingStudyTasks = scopedTasks.filter((task) => task.status !== 'completed').length
  const completedStudyTasks = scopedTasks.filter((task) => task.status === 'completed').length

  const lessonsCompletedLast7 = data.lessonProgress.filter((record) => {
    if (!record.completed) return false
    const stamp = record.updatedAt || record.lastViewedAt
    if (!stamp) return false
    const dateStr = dateInTimezone(new Date(stamp), timezone)
    return dateStr >= weekStartDate && dateStr <= todayDate
  }).length

  const tasksCompletedLast7 = scopedTasks.filter((task) => {
    if (task.status !== 'completed') return false
    const stamp = task.completedAt || task.updatedAt
    if (!stamp) return false
    const dateStr = dateInTimezone(new Date(stamp), timezone)
    return dateStr >= weekStartDate && dateStr <= todayDate
  }).length

  const pendingAssignments = courseSummaries.reduce((sum, item) => sum + item.pendingAssignments, 0)
  const overdueAssignments = courseSummaries.reduce((sum, item) => sum + item.overdueAssignments, 0)

  const courseNamesById = new Map(courseSummaries.map((item) => [item.listingId, item.courseName]))
  const weakTopics = data.weakTopics
    .filter((topic) => eligibleKeys.has(String(topic.listingId)))
    .slice(0, 10)
    .map((topic) => ({
      _id: String(topic._id),
      listingId: String(topic.listingId),
      courseName: courseNamesById.get(String(topic.listingId)) || 'Course',
      topic: topic.topic,
      evidenceSource: topic.evidenceSource,
      severity: Number(topic.severity) || 0,
    }))

  return {
    generatedAt: now.toISOString(),
    timezone,
    lessons: {
      totalCourses: courseSummaries.length,
      completedCourses,
      totalLessons,
      completedLessons,
      incompleteLessons,
      overallProgressPercent,
      averageCourseProgressPercent,
    },
    studyTime: {
      completedSessionsCount: data.completedSessions.length,
      totalActualMinutes: roundMinutes(totalActualMinutes),
      totalPlannedMinutes: roundMinutes(totalPlannedMinutes),
      todayActualMinutes: roundMinutes(todayActualMinutes),
      weeklyActualMinutes: roundMinutes(weeklyActualMinutes),
      dailyTargetMinutes: data.preferences.dailyAvailableMinutes,
    },
    consistency: {
      activeStudyDaysLast7: last7Dates.size,
      activeStudyDaysLast30: last30Dates.size,
      currentStreakDays: streakStats.currentStreakDays,
      longestStreakDays: streakStats.longestStreakDays,
      lastStudiedDate: streakStats.lastStudiedDate,
    },
    backlog: {
      incompleteLessons,
      pendingAssignments,
      overdueAssignments,
      pendingStudyTasks,
      completedStudyTasks,
      completedLast7Days: {
        lessons: lessonsCompletedLast7,
        tasks: tasksCompletedLast7,
        total: lessonsCompletedLast7 + tasksCompletedLast7,
      },
    },
    weakTopics,
    dataAvailability: {
      quizPerformanceAvailable: false,
      note: 'Quiz performance is unavailable because TeachOS does not currently store quiz results.',
    },
  }
}

export async function getCourseStudyProgress(database, studentUid, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  const data = await loadProgressInputs(database, studentUid)
  return {
    generatedAt: now.toISOString(),
    timezone: data.preferences.timezone,
    courses: buildCourseSummaries(data, now),
  }
}

export async function getWeeklyStudyActivity(database, studentUid, query = {}, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  let daysCount = 7
  if (query.days !== undefined) {
    const rawDays = String(query.days).trim()
    const parsedDays = /^\d+$/.test(rawDays) ? Number.parseInt(rawDays, 10) : Number.NaN
    if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 30) {
      throw httpError('days must be a whole number from 1 to 30.', 400, 'INVALID_ACTIVITY_DAYS')
    }
    daysCount = parsedDays
  }

  const data = await loadProgressInputs(database, studentUid)
  const timezone = data.preferences.timezone
  const endDate = query.endDate ? validDateString(query.endDate, 'endDate') : dateInTimezone(now, timezone)
  const startDate = addDays(endDate, -(daysCount - 1))

  const dayMap = new Map()
  const orderedDates = []
  for (let offset = 0; offset < daysCount; offset += 1) {
    const dateStr = addDays(startDate, offset)
    orderedDates.push(dateStr)
    dayMap.set(dateStr, {
      date: dateStr,
      dayLabel: weekdayShortLabel(dateStr),
      completedSessions: 0,
      actualMinutes: 0,
      plannedMinutes: 0,
      completedLessons: 0,
      completedTasks: 0,
    })
  }

  for (const session of data.completedSessions) {
    const dateStr = sessionCalendarDate(session, timezone)
    const bucket = dayMap.get(dateStr)
    if (!bucket) continue
    bucket.completedSessions += 1
    bucket.actualMinutes = roundMinutes(bucket.actualMinutes + (Number(session.actualMinutes) || 0))
    bucket.plannedMinutes = roundMinutes(bucket.plannedMinutes + (Number(session.plannedMinutes) || 0))
  }

  for (const record of data.lessonProgress) {
    if (!record.completed) continue
    const stamp = record.updatedAt || record.lastViewedAt
    if (!stamp) continue
    const dateStr = dateInTimezone(new Date(stamp), timezone)
    const bucket = dayMap.get(dateStr)
    if (bucket) bucket.completedLessons += 1
  }

  const eligibleKeys = new Set(data.eligible.map((item) => String(item.listingId)))
  for (const task of data.studyTasks) {
    if (task.status !== 'completed') continue
    if (task.listingId && !eligibleKeys.has(String(task.listingId))) continue
    const stamp = task.completedAt || task.updatedAt
    if (!stamp) continue
    const dateStr = dateInTimezone(new Date(stamp), timezone)
    const bucket = dayMap.get(dateStr)
    if (bucket) bucket.completedTasks += 1
  }

  const days = orderedDates.map((dateStr) => dayMap.get(dateStr))
  const totals = days.reduce((acc, day) => ({
    completedSessions: acc.completedSessions + day.completedSessions,
    actualMinutes: roundMinutes(acc.actualMinutes + day.actualMinutes),
    plannedMinutes: roundMinutes(acc.plannedMinutes + day.plannedMinutes),
    completedLessons: acc.completedLessons + day.completedLessons,
    completedTasks: acc.completedTasks + day.completedTasks,
  }), {
    completedSessions: 0,
    actualMinutes: 0,
    plannedMinutes: 0,
    completedLessons: 0,
    completedTasks: 0,
  })

  return {
    generatedAt: now.toISOString(),
    timezone,
    startDate,
    endDate,
    daysCount,
    dailyTargetMinutes: data.preferences.dailyAvailableMinutes,
    totals,
    days,
  }
}
