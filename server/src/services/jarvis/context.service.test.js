import test from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { getEligibleStudentEnrollments } from '../studentEnrollment.service.js'
import { getStudentAcademicContext, computeListingLessonProgress } from './context.service.js'
import {
  createStudyTask,
  createWeakTopic,
  getStudyPreferences,
  softDeleteStudyTask,
  upsertStudyPreferences,
} from './studyData.service.js'
import {
  generateBacklogRecoveryPlan,
  generateStudyPlan,
  getBacklogSummary,
  parseEstimatedMinutes,
  updatePlannedTaskStatus,
} from './planner.service.js'

class MockCollection {
  constructor() {
    this.docs = []
  }

  async insertOne(doc) {
    const stored = { ...doc, _id: doc._id || new ObjectId() }
    this.docs.push(stored)
    return { insertedId: stored._id }
  }

  async findOne(filter = {}) {
    return this.docs.find((doc) => this._match(doc, filter)) || null
  }

  find(filter = {}) {
    const matched = this.docs.filter((doc) => this._match(doc, filter))
    const chain = {
      project() { return chain },
      sort() { return chain },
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

  async updateOne(filter, update, options = {}) {
    const index = this.docs.findIndex((doc) => this._match(doc, filter))
    if (index === -1) {
      if (options.upsert) {
        const newDoc = { _id: new ObjectId(), ...(update.$setOnInsert || {}) }
        this._applyUpdate(newDoc, update)
        this.docs.push(newDoc)
        return { matchedCount: 0, upsertedCount: 1 }
      }
      return { matchedCount: 0, modifiedCount: 0 }
    }
    this._applyUpdate(this.docs[index], update)
    return { matchedCount: 1, modifiedCount: 1 }
  }

  async findOneAndUpdate(filter, update, options = {}) {
    const index = this.docs.findIndex((doc) => this._match(doc, filter))
    if (index === -1) return null
    this._applyUpdate(this.docs[index], update)
    return options.returnDocument === 'before' ? null : this.docs[index]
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
    if (!this.collections.has(name)) this.collections.set(name, new MockCollection())
    return this.collections.get(name)
  }
}

function jsonHasForbidden(value) {
  const text = JSON.stringify(value)
  return /studentEmail|studentName|"email"|stripeCheckout|token/i.test(text)
}

test('eligibility: no enrollments returns an empty list', async () => {
  const db = new MockDb()
  const rows = await getEligibleStudentEnrollments(db, 'student-a')
  assert.deepEqual(rows, [])
})

test('eligibility: free listing is eligible; unpaid paid listing is not', async () => {
  const db = new MockDb()
  const studentUid = 'student-a'
  const freeListingId = new ObjectId()
  const paidListingId = new ObjectId()

  await db.collection('listings').insertOne({
    _id: freeListingId,
    fee: 0,
    admissionFee: 0,
    monthlyTuitionFee: 0,
    pricingType: 'ONE_TIME',
  })
  await db.collection('listings').insertOne({
    _id: paidListingId,
    fee: 500,
    admissionFee: 200,
    monthlyTuitionFee: 500,
    pricingType: 'MONTHLY_SUBSCRIPTION',
  })
  await db.collection('studentEnrollments').insertOne({
    studentUid,
    listingId: freeListingId,
    status: 'active',
    createdAt: new Date(),
  })
  await db.collection('studentEnrollments').insertOne({
    studentUid,
    listingId: paidListingId,
    status: 'active',
    paymentStatus: 'pending',
    createdAt: new Date(),
  })

  const rows = await getEligibleStudentEnrollments(db, studentUid)
  assert.equal(rows.length, 1)
  assert.equal(String(rows[0].listingId), String(freeListingId))
})

test('eligibility: expired subscription is excluded', async () => {
  const db = new MockDb()
  const studentUid = 'student-a'
  const listingId = new ObjectId()
  await db.collection('listings').insertOne({
    _id: listingId,
    admissionFee: 0,
    monthlyTuitionFee: 500,
    pricingType: 'MONTHLY_SUBSCRIPTION',
  })
  await db.collection('studentEnrollments').insertOne({
    studentUid,
    listingId,
    status: 'active',
    paymentStatus: 'paid',
    admissionPaid: true,
    tuitionPaid: true,
    billingExpiresAt: new Date(Date.now() - 60_000),
    createdAt: new Date(),
  })
  const rows = await getEligibleStudentEnrollments(db, studentUid)
  assert.equal(rows.length, 0)
})

test('context: empty enrollments still returns defaults and no PII', async () => {
  const db = new MockDb()
  const context = await getStudentAcademicContext(db, 'student-empty')
  assert.deepEqual(context.enrollments, [])
  assert.equal(context.student.uid, 'student-empty')
  assert.equal(context.timezone, 'Asia/Dhaka')
  assert.equal(context.preferences.dailyAvailableMinutes, 120)
  assert.equal(jsonHasForbidden(context), false)
})

test('context: strips PII, isolates listings, and uses published-lesson progress formula', async () => {
  const db = new MockDb()
  const studentUid = 'student-a'
  const otherUid = 'student-b'
  const listingId = new ObjectId()
  const foreignListingId = new ObjectId()
  const lessonA = new ObjectId()
  const lessonB = new ObjectId()
  const foreignLesson = new ObjectId()

  await db.collection('listings').insertOne({
    _id: listingId,
    name: 'Physics',
    days: ['Sun', 'Tue'],
    startTime: '18:00',
    endTime: '20:00',
    admissionFee: 0,
    monthlyTuitionFee: 0,
    pricingType: 'ONE_TIME',
    teacherName: 'Ms. Rahman',
  })
  await db.collection('studentEnrollments').insertOne({
    studentUid,
    listingId,
    status: 'active',
    studentEmail: 'secret@example.com',
    studentName: 'Hidden Name',
    stripeCheckoutSessionId: 'cs_secret',
    createdAt: new Date(),
  })
  await db.collection('courseLessons').insertOne({
    _id: lessonA,
    listingId,
    title: 'Vectors',
    lessonNumber: 1,
    published: true,
    status: 'active',
    duration: '45 min',
  })
  await db.collection('courseLessons').insertOne({
    _id: lessonB,
    listingId,
    title: 'Kinematics',
    lessonNumber: 2,
    published: true,
    status: 'active',
    duration: '1h',
  })
  await db.collection('courseLessons').insertOne({
    _id: foreignLesson,
    listingId: foreignListingId,
    title: 'Other course lesson',
    published: true,
    status: 'active',
  })
  await db.collection('studentLessonProgress').insertOne({
    studentUid,
    listingId,
    lessonId: lessonA,
    completed: true,
    lastViewedAt: new Date(),
  })
  await db.collection('studentLessonProgress').insertOne({
    studentUid: otherUid,
    listingId,
    lessonId: lessonB,
    completed: true,
  })
  await db.collection('studyTasks').insertOne({
    studentUid: otherUid,
    listingId,
    title: 'Other student task',
    taskType: 'custom',
    status: 'pending',
    priorityScore: 0.9,
  })
  await db.collection('studyTasks').insertOne({
    studentUid,
    listingId,
    title: 'Revise vectors',
    taskType: 'revision',
    status: 'pending',
    priorityScore: 0.2,
  })

  const context = await getStudentAcademicContext(db, studentUid)
  assert.equal(context.enrollments.length, 1)
  assert.equal(context.enrollments[0].name, 'Physics')
  assert.equal(context.curriculum[0].lessons.length, 2)
  assert.equal(context.progress[0].totalLessons, 2)
  assert.equal(context.progress[0].completedLessons, 1)
  assert.equal(context.progress[0].progressPercent, 50)
  assert.equal(context.studyTasks.length, 1)
  assert.equal(context.studyTasks[0].title, 'Revise vectors')
  assert.equal(jsonHasForbidden(context), false)
  assert.equal(JSON.stringify(context).includes('Other course lesson'), false)
  assert.equal(JSON.stringify(context).includes(otherUid), false)
})

test('computeListingLessonProgress matches student.routes rounding', () => {
  const lessons = [{ _id: '1' }, { _id: '2' }, { _id: '3' }]
  const progress = [{ lessonId: '1', completed: true }]
  assert.equal(computeListingLessonProgress(lessons, progress).progressPercent, 33)
  assert.equal(computeListingLessonProgress([], []).progressPercent, 0)
})

test('context progress uses every published lesson even when curriculum output is capped', async () => {
  const db = new MockDb()
  const studentUid = 'student-a'
  const listingId = new ObjectId()
  const completedLessonId = new ObjectId()
  await db.collection('listings').insertOne({
    _id: listingId,
    name: 'Long course',
    admissionFee: 0,
    monthlyTuitionFee: 0,
    pricingType: 'ONE_TIME',
  })
  await db.collection('studentEnrollments').insertOne({ studentUid, listingId, status: 'active', createdAt: new Date() })
  for (let index = 0; index < 41; index += 1) {
    await db.collection('courseLessons').insertOne({
      _id: index === 0 ? completedLessonId : new ObjectId(),
      listingId,
      title: `Lesson ${index + 1}`,
      lessonNumber: index + 1,
      published: true,
      status: 'active',
    })
  }
  await db.collection('studentLessonProgress').insertOne({
    studentUid,
    listingId,
    lessonId: completedLessonId,
    completed: true,
  })

  const context = await getStudentAcademicContext(db, studentUid)
  assert.equal(context.curriculum[0].lessons.length, 40)
  assert.equal(context.progress[0].totalLessons, 41)
  assert.equal(context.progress[0].completedLessons, 1)
  assert.equal(context.progress[0].progressPercent, 2)
})

test('study preferences default, upsert, and reject unknown fields', async () => {
  const db = new MockDb()
  const studentUid = 'student-a'
  const defaults = await getStudyPreferences(db, studentUid)
  assert.equal(defaults.timezone, 'Asia/Dhaka')
  assert.equal(defaults.dailyAvailableMinutes, 120)

  const saved = await upsertStudyPreferences(db, studentUid, {
    dailyAvailableMinutes: 90,
    language: 'bn-BD',
    preferredWindows: [{ start: '07:00', end: '09:00' }],
  })
  assert.equal(saved.dailyAvailableMinutes, 90)
  assert.equal(saved.language, 'bn-BD')
  assert.equal(saved.preferredWindows[0].start, '07:00')

  await assert.rejects(
    () => upsertStudyPreferences(db, studentUid, { dailyAvailableMinutes: 90, unknown: true }),
    (error) => error.code === 'UNKNOWN_FIELD',
  )
})

test('study tasks and weak topics require eligible listings and soft-delete', async () => {
  const db = new MockDb()
  const studentUid = 'student-a'
  const listingId = new ObjectId()
  const otherListingId = new ObjectId()
  await db.collection('listings').insertOne({
    _id: listingId,
    admissionFee: 0,
    monthlyTuitionFee: 0,
    pricingType: 'ONE_TIME',
  })
  await db.collection('studentEnrollments').insertOne({
    studentUid,
    listingId,
    status: 'active',
    createdAt: new Date(),
  })

  await assert.rejects(
    () => createStudyTask(db, studentUid, {
      title: 'Sneaky',
      taskType: 'revision',
      listingId: String(otherListingId),
    }),
    (error) => error.code === 'COURSE_ENROLLMENT_REQUIRED',
  )

  const task = await createStudyTask(db, studentUid, {
    title: 'Finish kinematics',
    taskType: 'lesson',
    listingId: String(listingId),
    estimatedMinutes: 40,
  })
  assert.equal(task.status, 'pending')
  assert.equal(String(task.listingId), String(listingId))

  const removed = await softDeleteStudyTask(db, studentUid, String(task._id))
  assert.equal(removed.removed, true)
  const stored = await db.collection('studyTasks').findOne({ _id: task._id })
  assert.equal(stored.status, 'removed')

  await assert.rejects(
    () => createWeakTopic(db, studentUid, {
      listingId: String(otherListingId),
      topic: 'Integration',
      evidenceSource: 'self_reported',
      severity: 0.8,
    }),
    (error) => error.code === 'COURSE_ENROLLMENT_REQUIRED',
  )

  const topic = await createWeakTopic(db, studentUid, {
    listingId: String(listingId),
    topic: 'Kinematics graphs',
    evidenceSource: 'incomplete_lesson',
    severity: 0.6,
  })
  assert.equal(topic.topic, 'Kinematics graphs')
})

test('planner deterministically prioritises due work, saves a daily plan, and updates planned task state', async () => {
  const db = new MockDb()
  const studentUid = 'student-a'
  const listingId = new ObjectId()
  const assignmentId = new ObjectId()
  await db.collection('listings').insertOne({ _id: listingId, name: 'Computer Networks', admissionFee: 0, monthlyTuitionFee: 0, pricingType: 'ONE_TIME' })
  await db.collection('studentEnrollments').insertOne({ studentUid, listingId, status: 'active', createdAt: new Date() })
  await db.collection('courseLessons').insertOne({ _id: new ObjectId(), listingId, title: 'Routing basics', duration: '45 min', published: true, status: 'active' })
  await db.collection('assignments').insertOne({ _id: assignmentId, listingId, title: 'Subnetting worksheet', dueDate: '2026-12-13', status: 'active' })
  await db.collection('studentStudyPreferences').insertOne({
    studentUid,
    timezone: 'Asia/Dhaka',
    dailyAvailableMinutes: 60,
    breakMinutes: 5,
    preferredWindows: [{ start: '18:00', end: '20:00' }],
  })

  const plan = await generateStudyPlan(db, studentUid, { planType: 'daily', startDate: '2026-12-13' }, { now: new Date('2026-12-13T08:00:00Z') })
  assert.equal(plan.planType, 'daily')
  assert.equal(plan.totalPlannedMinutes, 45)
  assert.equal(plan.tasks.length, 1)
  assert.equal(plan.tasks[0].source, 'assignment')
  assert.equal(plan.tasks[0].title, 'Subnetting worksheet')
  assert.equal(plan.tasks[0].startTime, '18:00')

  const updated = await updatePlannedTaskStatus(db, studentUid, String(plan._id), plan.tasks[0].key, { status: 'missed' })
  assert.equal(updated.task.status, 'missed')
})

test('backlog does not promise a clearance date when any duration is only a fallback estimate', async () => {
  const db = new MockDb()
  const studentUid = 'student-a'
  const listingId = new ObjectId()
  await db.collection('listings').insertOne({ _id: listingId, name: 'Physics', admissionFee: 0, monthlyTuitionFee: 0, pricingType: 'ONE_TIME' })
  await db.collection('studentEnrollments').insertOne({ studentUid, listingId, status: 'active', createdAt: new Date() })
  await db.collection('courseLessons').insertOne({ _id: new ObjectId(), listingId, title: 'Unknown duration lesson', published: true, status: 'active' })
  await db.collection('studentStudyPreferences').insertOne({ studentUid, timezone: 'Asia/Dhaka', dailyAvailableMinutes: 90, breakMinutes: 5, preferredWindows: [{ start: '18:00', end: '20:00' }] })

  const backlog = await getBacklogSummary(db, studentUid, { startDate: '2026-12-13', now: new Date('2026-12-13T08:00:00Z') })
  assert.equal(backlog.totalItems, 1)
  assert.equal(backlog.unknownDurationCount, 1)
  assert.equal(backlog.expectedClearanceDate, null)

  const recovery = await generateBacklogRecoveryPlan(db, studentUid, { startDate: '2026-12-13', days: 3 }, { now: new Date('2026-12-13T08:00:00Z') })
  assert.equal(recovery.planType, 'backlog_recovery')
  assert.equal(recovery.tasks.length, 1)
})

test('duration parsing supports the lesson formats used by TeachOS', () => {
  assert.equal(parseEstimatedMinutes('45 min'), 45)
  assert.equal(parseEstimatedMinutes('1h 15 min'), 75)
  assert.equal(parseEstimatedMinutes('not supplied'), null)
})
