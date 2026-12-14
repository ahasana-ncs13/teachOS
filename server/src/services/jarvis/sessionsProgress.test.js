import test from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import {
  cancelStudySession,
  completeStudySession,
  getActiveStudySession,
  listStudySessionHistory,
  pauseStudySession,
  resumeStudySession,
  startStudySession,
} from './sessions.service.js'
import {
  computeStudyStreaks,
  getCourseStudyProgress,
  getStudyProgressOverview,
  getWeeklyStudyActivity,
} from './progress.service.js'
import { createStudyTask, createWeakTopic } from './studyData.service.js'

class MockCollection {
  constructor(name = '') {
    this.name = name
    this.docs = []
  }

  async insertOne(doc) {
    if (
      this.name === 'studySessions' &&
      ['active', 'paused'].includes(doc.status) &&
      this.docs.some((item) => item.studentUid === doc.studentUid && ['active', 'paused'].includes(item.status))
    ) {
      const err = new Error('E11000 duplicate key error')
      err.code = 11000
      throw err
    }
    const stored = { ...doc, _id: doc._id || new ObjectId() }
    this.docs.push(stored)
    return { insertedId: stored._id }
  }

  async findOne(filter = {}) {
    return this.docs.find((doc) => this._match(doc, filter)) || null
  }

  find(filter = {}) {
    let matched = this.docs.filter((doc) => this._match(doc, filter))
    const chain = {
      project() { return chain },
      sort(spec = {}) {
        const entries = Object.entries(spec)
        matched = [...matched].sort((a, b) => {
          for (const [field, dir] of entries) {
            const av = a[field] instanceof Date ? a[field].getTime() : (a[field] ?? 0)
            const bv = b[field] instanceof Date ? b[field].getTime() : (b[field] ?? 0)
            if (av !== bv) return dir < 0 ? (bv > av ? 1 : -1) : (av > bv ? 1 : -1)
          }
          return 0
        })
        return chain
      },
      skip(n) {
        return {
          limit: (count) => ({ toArray: async () => matched.slice(n, n + count) }),
          toArray: async () => matched.slice(n),
        }
      },
      limit(n) { return { toArray: async () => matched.slice(0, n) } },
      toArray: async () => matched,
    }
    return chain
  }

  async countDocuments(filter = {}) {
    return this.docs.filter((doc) => this._match(doc, filter)).length
  }

  async updateOne(filter, update) {
    const index = this.docs.findIndex((doc) => this._match(doc, filter))
    if (index === -1) return { matchedCount: 0, modifiedCount: 0 }
    this._applyUpdate(this.docs[index], update)
    return { matchedCount: 1, modifiedCount: 1 }
  }

  async findOneAndUpdate(filter, update, options = {}) {
    const index = this.docs.findIndex((doc) => this._match(doc, filter))
    if (index === -1) return null
    const before = { ...this.docs[index] }
    this._applyUpdate(this.docs[index], update)
    return options.returnDocument === 'before' ? before : this.docs[index]
  }

  _applyUpdate(doc, update) {
    if (update.$set) Object.assign(doc, update.$set)
    if (update.$setOnInsert) {
      for (const [key, value] of Object.entries(update.$setOnInsert)) {
        if (doc[key] === undefined) doc[key] = value
      }
    }
  }

  _match(doc, filter) {
    for (const [key, value] of Object.entries(filter)) {
      const actual = doc[key]
      if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof ObjectId) && !(value instanceof Date)) {
        if (value.$in) {
          const wanted = value.$in.map(String)
          if (!wanted.includes(String(actual))) return false
        }
        if (value.$nin) {
          const blocked = value.$nin.map(String)
          if (blocked.includes(String(actual))) return false
        }
        if (Object.hasOwn(value, '$ne') && String(actual) === String(value.$ne)) return false
        continue
      }
      if (value instanceof ObjectId) {
        if (String(actual) !== String(value)) return false
        continue
      }
      if (actual !== value) return false
    }
    return true
  }
}

class MockDb {
  constructor() {
    this.collections = new Map()
  }

  collection(name) {
    if (!this.collections.has(name)) this.collections.set(name, new MockCollection(name))
    return this.collections.get(name)
  }
}

async function seedStudentCourse(db, { studentUid = 'student-a', listingName = 'Algorithms' } = {}) {
  const listingId = new ObjectId()
  const lesson1 = new ObjectId()
  const lesson2 = new ObjectId()
  await db.collection('listings').insertOne({
    _id: listingId,
    name: listingName,
    category: 'Online',
    deliveryMode: 'recorded',
    admissionFee: 0,
    monthlyTuitionFee: 0,
    pricingType: 'ONE_TIME',
    status: 'active',
  })
  await db.collection('studentEnrollments').insertOne({
    studentUid,
    listingId,
    status: 'active',
    createdAt: new Date('2026-12-01T00:00:00Z'),
  })
  await db.collection('courseLessons').insertOne({
    _id: lesson1,
    listingId,
    title: 'Asymptotic Notation',
    lessonNumber: 1,
    duration: '40 min',
    published: true,
    status: 'active',
  })
  await db.collection('courseLessons').insertOne({
    _id: lesson2,
    listingId,
    title: 'Divide and Conquer',
    lessonNumber: 2,
    duration: '50 min',
    published: true,
    status: 'active',
  })
  return { listingId, lesson1, lesson2 }
}

test('study sessions: validates enrollment, lesson, task ownership, and unknown fields', async () => {
  const db = new MockDb()
  const { listingId, lesson1 } = await seedStudentCourse(db)
  const foreignListingId = new ObjectId()

  await assert.rejects(
    () => startStudySession(db, 'student-a', { listingId: String(listingId), badField: true }),
    (err) => err.code === 'UNKNOWN_FIELD',
  )

  await assert.rejects(
    () => startStudySession(db, 'student-a', { listingId: String(foreignListingId) }),
    (err) => err.code === 'COURSE_ENROLLMENT_REQUIRED',
  )

  await assert.rejects(
    () => startStudySession(db, 'student-a', { listingId: String(listingId), lessonId: String(new ObjectId()) }),
    (err) => err.code === 'LESSON_NOT_FOUND',
  )

  const foreignTask = await createStudyTask(db, 'student-b', {
    title: 'Other task',
    taskType: 'custom',
    estimatedMinutes: 30,
  })
  await assert.rejects(
    () => startStudySession(db, 'student-a', { taskId: String(foreignTask._id) }),
    (err) => err.code === 'STUDY_TASK_NOT_FOUND',
  )

  const ownTask = await createStudyTask(db, 'student-a', {
    title: 'Study Big-O',
    taskType: 'lesson',
    listingId: String(listingId),
    lessonId: String(lesson1),
    estimatedMinutes: 35,
  })

  const session = await startStudySession(db, 'student-a', {
    taskId: String(ownTask._id),
    lessonId: String(lesson1),
  }, { now: new Date('2026-12-14T10:00:00Z') })

  assert.equal(session.status, 'active')
  assert.equal(String(session.listingId), String(listingId))
  assert.equal(session.plannedMinutes, 35)
  assert.equal(session.courseName, 'Algorithms')
  assert.equal(session.lessonTitle, 'Asymptotic Notation')

  const updatedTask = await db.collection('studyTasks').findOne({ _id: ownTask._id })
  assert.equal(updatedTask.status, 'in_progress')
})

test('study sessions: enforces single active/paused session and prevents duplicate completion', async () => {
  const db = new MockDb()
  const { listingId } = await seedStudentCourse(db)

  const s1 = await startStudySession(
    db,
    'student-a',
    { listingId: String(listingId), plannedMinutes: 45 },
    { now: new Date('2026-12-14T10:00:00Z') },
  )

  await assert.rejects(
    () => startStudySession(db, 'student-a', { listingId: String(listingId) }),
    (err) => err.code === 'ACTIVE_SESSION_EXISTS' && err.status === 409,
  )

  const paused = await pauseStudySession(db, 'student-a', String(s1._id), {
    now: new Date('2026-12-14T10:25:00Z'),
  })
  assert.equal(paused.status, 'paused')
  assert.equal(paused.actualMinutes, 25)
  assert.equal(paused.actualSeconds, 1500)

  // Still cannot start a second session while paused
  await assert.rejects(
    () => startStudySession(db, 'student-a', { listingId: String(listingId) }),
    (err) => err.code === 'ACTIVE_SESSION_EXISTS',
  )

  // Cannot pause an already paused session
  await assert.rejects(
    () => pauseStudySession(db, 'student-a', String(s1._id)),
    (err) => err.code === 'INVALID_SESSION_TRANSITION',
  )

  // Pause gap of 20 minutes must NOT be counted
  const resumed = await resumeStudySession(db, 'student-a', String(s1._id), {
    now: new Date('2026-12-14T10:45:00Z'),
  })
  assert.equal(resumed.status, 'active')

  // Cannot resume an active session
  await assert.rejects(
    () => resumeStudySession(db, 'student-a', String(s1._id)),
    (err) => err.code === 'INVALID_SESSION_TRANSITION',
  )

  const liveActive = await getActiveStudySession(db, 'student-a', {
    now: new Date('2026-12-14T10:55:00Z'),
  })
  assert.equal(liveActive.actualMinutes, 35)

  // Other student cannot complete or view Student A's session
  await assert.rejects(
    () => completeStudySession(db, 'student-b', String(s1._id)),
    (err) => err.code === 'STUDY_SESSION_NOT_FOUND',
  )
  assert.equal(await getActiveStudySession(db, 'student-b'), null)

  const completed = await completeStudySession(
    db,
    'student-a',
    String(s1._id),
    { notes: 'Finished recurrence relations' },
    { now: new Date('2026-12-14T11:05:00Z') },
  )
  assert.equal(completed.status, 'completed')
  assert.equal(completed.actualMinutes, 45)
  assert.equal(completed.actualSeconds, 2700)
  assert.equal(completed.notes, 'Finished recurrence relations')

  // Duplicate completion rejected
  await assert.rejects(
    () => completeStudySession(db, 'student-a', String(s1._id)),
    (err) => err.code === 'SESSION_ALREADY_FINALIZED' && err.status === 409,
  )

  assert.equal(await getActiveStudySession(db, 'student-a'), null)

  // Now student can start a new session
  const s2 = await startStudySession(
    db,
    'student-a',
    { listingId: String(listingId), plannedMinutes: 20 },
    { now: new Date('2026-12-14T12:00:00Z') },
  )
  assert.equal(s2.status, 'active')
})

test('study sessions: non-negative duration under clock skew, cancel zeroes time, and markTaskCompleted works', async () => {
  const db = new MockDb()
  const { listingId } = await seedStudentCourse(db)
  const task = await createStudyTask(db, 'student-a', {
    title: 'Practice trees',
    taskType: 'revision',
    listingId: String(listingId),
    estimatedMinutes: 30,
  })

  const s1 = await startStudySession(
    db,
    'student-a',
    { taskId: String(task._id) },
    { now: new Date('2026-12-14T10:00:00Z') },
  )
  const completed = await completeStudySession(
    db,
    'student-a',
    String(s1._id),
    { markTaskCompleted: true },
    { now: new Date('2026-12-14T09:59:00Z') },
  )
  assert.equal(completed.actualMinutes, 0)
  assert.equal(completed.actualSeconds, 0)

  const completedTask = await db.collection('studyTasks').findOne({ _id: task._id })
  assert.equal(completedTask.status, 'completed')

  const s2 = await startStudySession(
    db,
    'student-a',
    { listingId: String(listingId), plannedMinutes: 25 },
    { now: new Date('2026-12-14T11:00:00Z') },
  )
  const cancelled = await cancelStudySession(
    db,
    'student-a',
    String(s2._id),
    { notes: 'Interrupted' },
    { now: new Date('2026-12-14T11:10:00Z') },
  )
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.actualMinutes, 0)
  assert.equal(cancelled.actualSeconds, 0)

  const history = await listStudySessionHistory(db, 'student-a', { page: 1, limit: 10 })
  assert.equal(history.total, 2)
})

test('progress overview, per-course breakdown, weekly activity, and streaks isolate completed sessions and respect Asia/Dhaka', async () => {
  const db = new MockDb()
  const { listingId: algoId, lesson1 } = await seedStudentCourse(db, { studentUid: 'student-a', listingName: 'Algorithms' })
  const { listingId: netId } = await seedStudentCourse(db, { studentUid: 'student-a', listingName: 'Networks' })

  await db.collection('studentStudyPreferences').insertOne({
    studentUid: 'student-a',
    timezone: 'Asia/Dhaka',
    dailyAvailableMinutes: 90,
  })
  await db.collection('studentLessonProgress').insertOne({
    studentUid: 'student-a',
    listingId: algoId,
    lessonId: lesson1,
    completed: true,
    updatedAt: new Date('2026-12-14T04:00:00Z'), // 10:00 Dhaka on 2026-12-14
  })
  await db.collection('assignments').insertOne({
    _id: new ObjectId(),
    listingId: netId,
    title: 'Routing lab',
    dueDate: '2026-12-10',
    status: 'active',
  })
  await createWeakTopic(db, 'student-a', {
    listingId: String(netId),
    topic: 'Subnetting',
    evidenceSource: 'self_reported',
    severity: 0.85,
  })

  // Completed session yesterday (2026-12-13 21:00 Dhaka = 15:00Z)
  await db.collection('studySessions').insertOne({
    studentUid: 'student-a',
    listingId: algoId,
    plannedMinutes: 45,
    actualMinutes: 40,
    actualSeconds: 2400,
    status: 'completed',
    startedAt: new Date('2026-12-13T14:20:00Z'),
    endedAt: new Date('2026-12-13T15:00:00Z'),
  })
  // Completed session today (2026-12-14 00:30 Dhaka = 2026-12-13T18:30Z)
  await db.collection('studySessions').insertOne({
    studentUid: 'student-a',
    listingId: netId,
    plannedMinutes: 30,
    actualMinutes: 30,
    actualSeconds: 1800,
    status: 'completed',
    startedAt: new Date('2026-12-13T18:00:00Z'),
    endedAt: new Date('2026-12-13T18:30:00Z'),
  })
  // Active + cancelled sessions must NOT be counted in progress metrics
  await db.collection('studySessions').insertOne({
    studentUid: 'student-a',
    listingId: netId,
    plannedMinutes: 60,
    actualMinutes: 50,
    status: 'cancelled',
    startedAt: new Date('2026-12-14T02:00:00Z'),
    endedAt: new Date('2026-12-14T02:50:00Z'),
  })
  // Another student's completed session must NOT leak
  await db.collection('studySessions').insertOne({
    studentUid: 'student-b',
    listingId: algoId,
    plannedMinutes: 90,
    actualMinutes: 90,
    status: 'completed',
    startedAt: new Date('2026-12-14T01:00:00Z'),
    endedAt: new Date('2026-12-14T02:30:00Z'),
  })

  const now = new Date('2026-12-14T06:00:00Z') // 12:00 Dhaka on 2026-12-14
  const overview = await getStudyProgressOverview(db, 'student-a', { now })
  assert.equal(overview.timezone, 'Asia/Dhaka')
  assert.equal(overview.lessons.totalCourses, 2)
  assert.equal(overview.lessons.totalLessons, 4)
  assert.equal(overview.lessons.completedLessons, 1)
  assert.equal(overview.lessons.overallProgressPercent, 25)
  assert.equal(overview.studyTime.completedSessionsCount, 2)
  assert.equal(overview.studyTime.totalActualMinutes, 70)
  assert.equal(overview.studyTime.totalPlannedMinutes, 75)
  assert.equal(overview.studyTime.todayActualMinutes, 30)
  assert.equal(overview.studyTime.weeklyActualMinutes, 70)
  assert.equal(overview.consistency.activeStudyDaysLast7, 2)
  assert.equal(overview.consistency.currentStreakDays, 2)
  assert.equal(overview.consistency.longestStreakDays, 2)
  assert.equal(overview.backlog.pendingAssignments, 1)
  assert.equal(overview.backlog.overdueAssignments, 1)
  assert.equal(overview.weakTopics.length, 1)
  assert.equal(overview.weakTopics[0].courseName, 'Networks')
  assert.equal(overview.dataAvailability.quizPerformanceAvailable, false)

  const perCourse = await getCourseStudyProgress(db, 'student-a', { now })
  const algoCourse = perCourse.courses.find((c) => c.courseName === 'Algorithms')
  const netCourse = perCourse.courses.find((c) => c.courseName === 'Networks')
  assert.equal(algoCourse.progressPercent, 50)
  assert.equal(algoCourse.actualStudyMinutes, 40)
  assert.equal(netCourse.progressPercent, 0)
  assert.equal(netCourse.actualStudyMinutes, 30)
  assert.equal(netCourse.overdueAssignments, 1)

  const weekly = await getWeeklyStudyActivity(db, 'student-a', { days: '7' }, { now })
  assert.equal(weekly.days.length, 7)
  assert.equal(weekly.endDate, '2026-12-14')
  assert.equal(weekly.totals.actualMinutes, 70)
  assert.equal(weekly.totals.completedLessons, 1)

  await assert.rejects(
    () => getWeeklyStudyActivity(db, 'student-a', { days: '7abc' }, { now }),
    (err) => err.code === 'INVALID_ACTIVITY_DAYS',
  )
})

test('computeStudyStreaks handles yesterday grace and longest streak accurately', () => {
  const streaks = computeStudyStreaks(
    new Set(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-12', '2026-12-13']),
    '2026-12-14',
  )
  assert.equal(streaks.currentStreakDays, 2)
  assert.equal(streaks.longestStreakDays, 3)
  assert.equal(streaks.lastStudiedDate, '2026-12-13')

  const broken = computeStudyStreaks(new Set(['2026-12-10']), '2026-12-14')
  assert.equal(broken.currentStreakDays, 0)
  assert.equal(broken.longestStreakDays, 1)
})
