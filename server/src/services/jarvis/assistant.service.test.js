import test from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import {
  chatWithJarvis,
  deleteJarvisConversation,
  detectJarvisIntent,
  getJarvisConversation,
  getJarvisSummary,
  listJarvisConversations,
  parseStudyDurationMinutes,
} from './assistant.service.js'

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
    if (!this.collections.has(name)) this.collections.set(name, new MockCollection())
    return this.collections.get(name)
  }
}

async function seedEnrolledStudent(db) {
  const listingId = new ObjectId()
  await db.collection('listings').insertOne({
    _id: listingId,
    name: 'Computer Networks',
    admissionFee: 0,
    monthlyTuitionFee: 0,
    pricingType: 'ONE_TIME',
    status: 'active',
  })
  await db.collection('studentEnrollments').insertOne({
    studentUid: 'student-a',
    studentEmail: 'hidden@example.com',
    studentName: 'Hidden Student',
    listingId,
    status: 'active',
    createdAt: new Date('2026-12-01T00:00:00Z'),
  })
  await db.collection('courseLessons').insertOne({
    _id: new ObjectId(),
    listingId,
    title: 'IP Subnetting',
    lessonNumber: 1,
    duration: '60 min',
    published: true,
    status: 'active',
  })
  await db.collection('courseLessons').insertOne({
    _id: new ObjectId(),
    listingId,
    title: 'OSPF Routing',
    lessonNumber: 2,
    duration: '45 min',
    published: true,
    status: 'active',
  })
  await db.collection('studentStudyPreferences').insertOne({
    studentUid: 'student-a',
    timezone: 'Asia/Dhaka',
    dailyAvailableMinutes: 60,
    breakMinutes: 5,
    preferredWindows: [{ start: '18:00', end: '22:00' }],
  })
  return { listingId }
}

test('duration parsing & intent detection handle study commands accurately', () => {
  assert.equal(parseStudyDurationMinutes('Create a two-hour study plan'), 120)
  assert.equal(parseStudyDurationMinutes('I only have 90 minutes today'), 90)
  assert.equal(parseStudyDurationMinutes('1h 30m'), 90)
  assert.equal(parseStudyDurationMinutes('5 minutes'), null)

  assert.equal(detectJarvisIntent('Create a two-hour study plan'), 'plan_generate')
  assert.equal(detectJarvisIntent("I missed yesterday's study plan"), 'plan_generate')
  assert.equal(detectJarvisIntent('Show my backlog'), 'backlog')
  assert.equal(detectJarvisIntent('Explain my progress'), 'progress')
  assert.equal(detectJarvisIntent('What should I study today?'), 'plan_view')
})

test('chatWithJarvis calls deterministic planner, grounds prompt without PII, and persists conversation', async () => {
  const db = new MockDb()
  await seedEnrolledStudent(db)
  let capturedPrompt = ''

  const mockProvider = {
    getModelInfo: () => ({ provider: 'ollama', chatModel: 'qwen2.5' }),
    checkHealth: async () => ({ available: true, status: 'online', provider: 'ollama', chatModel: 'qwen2.5' }),
    generateResponse: async ({ systemPrompt }) => {
      capturedPrompt = systemPrompt
      return { text: 'Start with IP Subnetting for 60 minutes, then OSPF Routing for 45 minutes.', model: 'qwen2.5' }
    },
  }

  const now = new Date('2026-12-14T08:00:00Z')
  const res = await chatWithJarvis(
    db,
    'student-a',
    { message: 'Create a two-hour study plan' },
    { now, aiProvider: mockProvider },
  )

  assert.equal(res.aiMode, 'ollama')
  assert.equal(res.aiAvailable, true)
  assert.equal(res.intent, 'plan_generate')
  assert.equal(res.studySnapshot.todayPlan.tasks.length, 2)
  assert.equal(res.studySnapshot.todayPlan.totalPlannedMinutes, 105)
  assert.equal(capturedPrompt.includes('Computer Networks'), true)
  assert.equal(capturedPrompt.includes('IP Subnetting'), true)
  assert.equal(capturedPrompt.includes('hidden@example.com'), false)
  assert.equal(res.conversation.messages.length, 2)

  // Follow-up message appends to the same conversation
  const followUp = await chatWithJarvis(
    db,
    'student-a',
    { message: 'Show my backlog', conversationId: String(res.conversation._id) },
    { now, aiProvider: mockProvider },
  )
  assert.equal(followUp.conversation.messages.length, 4)
})

test('chatWithJarvis gracefully falls back when Ollama is offline and isolates student conversations', async () => {
  const db = new MockDb()
  await seedEnrolledStudent(db)

  const offlineProvider = {
    getModelInfo: () => ({ provider: 'ollama', chatModel: 'qwen2.5' }),
    checkHealth: async () => ({ available: false, status: 'offline', provider: 'ollama', chatModel: 'qwen2.5', reason: 'Offline' }),
    generateResponse: async () => {
      const err = new Error('Local AI engine is offline')
      err.status = 503
      err.code = 'AI_UNAVAILABLE'
      throw err
    },
  }

  const now = new Date('2026-12-14T08:00:00Z')
  const res = await chatWithJarvis(
    db,
    'student-a',
    { message: 'Show my backlog' },
    { now, aiProvider: offlineProvider },
  )
  assert.equal(res.aiMode, 'offline_fallback')
  assert.equal(res.aiAvailable, false)
  assert.equal(res.reply.content.includes('2 backlog item'), true)

  // Other student cannot read or delete Student A's conversation
  await assert.rejects(
    () => getJarvisConversation(db, 'student-b', String(res.conversation._id)),
    (err) => err.code === 'CONVERSATION_NOT_FOUND',
  )
  await assert.rejects(
    () => deleteJarvisConversation(db, 'student-b', String(res.conversation._id)),
    (err) => err.code === 'CONVERSATION_NOT_FOUND',
  )

  const listA = await listJarvisConversations(db, 'student-a')
  assert.equal(listA.total, 1)

  const removed = await deleteJarvisConversation(db, 'student-a', String(res.conversation._id), { now })
  assert.equal(removed.removed, true)
  const listAfter = await listJarvisConversations(db, 'student-a')
  assert.equal(listAfter.total, 0)

  const summary = await getJarvisSummary(db, 'student-a', { now, aiProvider: offlineProvider })
  assert.equal(summary.aiHealth.available, false)
  assert.equal(summary.backlog.totalItems, 2)
  assert.equal('baseUrl' in summary.aiHealth, false)
})
