# TeachOS JARVIS — Implementation Status

**Current phase:** Phase 5 complete (JARVIS assistant backend & Student Portal UI)  
**Next phase (do not start until user approval):** Phase 6 — Voice Assistant (Web Speech API)  
**Date:** 2026-12-14  
**Codebase inspected:** `E:/CODING/teachOS` (`main`, local working tree present)

This document is the handoff source of truth for later agents. Do not invent collections, quiz/exam scores, or paid AI vendors. All study planning must work with Ollama offline.

---

## 1. Architecture summary (as the repo actually works)

TeachOS is an npm-workspaces monorepo:

| Package | Stack |
| --- | --- |
| `client/` | React 19, Vite 8, React Router 7, Axios (`client/src/lib/api.js`), Firebase Auth, Tailwind 4 + modular CSS, `react-icons/fi`, oxlint |
| `server/` | Node ESM, Express 5, official `mongodb` driver v7 (`ServerApiVersion.v1`, `strict: false`), `jose` Firebase ID token verify, **no Mongoose**, **no `controllers/` folder** |

Canonical roles (DB `users.role`, `superAdmin` → `admin`): `admin`, `teacher`, `student`. Identity for private APIs is `req.authUid` / `req.user` from `verifyToken` (`server/src/middleware/auth.js`). Never trust client-supplied roles or UIDs.

**Enrollment model (critical):** students enroll in **`listings`**, keyed by `listingId` (`ObjectId`). Curriculum, progress, live class, and assignment records are listing-scoped, not `courses`-scoped.

**Deterministic vs LLM split (product rule):**

- Backend code owns: eligibility, priority scores, daily/weekly plans, backlog, session timers, progress %, reminder scheduling, retrieval ranking/confidence.
- LLM (Ollama, later phases) only: explain, coach, summarize, answer questions **using retrieved/aggregated facts**. Never invent lessons, enrollments, exam dates, hours, or progress.

---

## 2. Exact route mounting strategy (legacy `/api` middleware trap)

### 2.1 What the trap is

`server/src/index.js` mounts a **legacy inline auth middleware on `/api`** (currently ~lines 58–135) **before** `express` routers.

When mounted at `/api`, Express sets `request.path` **without** the `/api` prefix. Example: HTTP `GET /api/student/dashboard` → `request.path === '/student/dashboard'`.

Bypass (skip this middleware entirely) if `request.path` is:

- `/health`
- `/courses`
- `/users/me`
- starts with `/notifications`
- starts with `/platforms`
- starts with `/admin`
- starts with `/listings`
- starts with `/student`
- starts with `/stripe`
- starts with `/teacher`
- starts with `/course-management`

Anything else hits the legacy middleware, which:

1. Parses a “requested UID” from path/body (legacy teacher workspace routes like `/api/dashboard/:uid`).
2. Verifies the Firebase Bearer token.
3. Loads `users` and sets `request.authUid` / `request.user`.
4. Applies teacher platform-fee gates on non-GET teacher mutations.
5. **Rejects non-teacher, non-admin roles with 403 `ROLE_FORBIDDEN`.**

**Consequence:** a student hitting `/api/jarvis/...` or `/api/ai/...` would be authenticated then **forbidden**, even if a later router applied `requireRole('student')`.

### 2.2 Required mounting for JARVIS (do not invent a top-level `/api/jarvis`)

| Feature | HTTP prefix | Why it is safe |
| --- | --- | --- |
| Student study prefs, plans, backlog, sessions, JARVIS chat, course tutor | `/api/student/...` | Already bypassed; `studentRouter` already applies `verifyToken` + `requireRole('student')` via `studentRouter.use('/student', ...)` |
| Teacher AI insights / quiz drafts | `/api/teacher/...` | Already bypassed; **there is no general teacher router today** — only `teacherSubscriptionRouter` at `/teacher/subscription`. Add a new router (e.g. `server/src/routes/teacherJarvis.routes.js`) with its own `verifyToken` + `requireRole('teacher')` + `requireTeacherSubscriptionAccess` on mutations |
| Teacher PDF/text ingestion | `/api/course-management/:listingId/ai-resources` | Already bypassed; `courseManagementRouter` is mounted at `/api/course-management` and already uses `verifyToken`, `requireRole('teacher')`, `requireTeacherSubscriptionAccess` |

If a future agent *must* add a path outside those prefixes, they must **both**:

1. Add the prefix to the line-59 bypass list in `server/src/index.js`, **and**
2. Apply `verifyToken` + `requireRole(...)` on the new router.

Do not rely on the legacy middleware as JARVIS auth: it is teacher-workspace oriented and would still 403 students.

### 2.3 Existing mounts (`server/src/index.js` ~874–882)

```
app.use('/api', courseRouter)
app.use('/api', listingRouter)
app.use('/api', studentRouter)
app.use('/api', platformRouter)
app.use('/api', userRouter)
app.use('/api/course-management', courseManagementRouter)
app.use('/api', teacherSubscriptionRouter)
app.use('/api/notifications', notificationRouter)
app.use('/api', paymentRouter)
```

Global `express.json({ limit: '100kb' })` is already applied. Binary/PDF uploads **must not** go through that JSON parser as the body; copy the course-video pattern: stream `req` into GridFS (`pipeline(req, sizeLimit, upload)`) on `POST /api/course-management/:listingId/videos` (`courseManagement.service.js` `uploadCourseVideo`). Legacy teacher files use `express.raw({ type: 'application/octet-stream', limit: '10mb' })` on `/api/actions/resources/:uid/file`.

Database-not-ready guard: `app.use('/api', ...)` returns 503 `DATABASE_INITIALIZING` until indexes finish.

---

## 3. Auth, validation, audit, notifications (reuse these)

### Auth (`server/src/middleware/auth.js`)

- `verifyToken`: Firebase JWKS via `jose`, then Mongo `users` lookup. Sets `req.authUid`, `req.user.{uid,email,role,platformId,fullName,status}`. Missing profile → 403 `USER_PROFILE_REQUIRED`. `status: 'removed'` → 403 `ACCOUNT_DEACTIVATED`.
- `requireRole(...roles)`: **admin passes every check**.
- `requireTeacherSubscriptionAccess`: teachers only, skipped on GET; 402 `TEACHER_SUBSCRIPTION_PAYMENT_REQUIRED` / `TEACHER_ACCOUNT_SUSPENDED` when past_due/suspended.

Frontend `ProtectedRoute` (`client/src/App.jsx`) is **stricter than the API**: admin users are redirected to `/admin` and cannot open `/student/*`. Server-side, admin can still call student routes if they have a token; JARVIS must still key all student data by `req.authUid`, never by a client-supplied student id.

### Validation (`server/src/utils/validation.js`)

Always use: `parseObjectId`, `sanitizeInput` (unknown fields rejected), `assertNoOperatorInjection`, `validatePagination` (default 20, max 100), `validateSchema`.

### Errors (`server/src/middleware/error.js`)

`{ message, code }` only. No stack traces to clients.

### Security (`server/src/middleware/security.js`)

Headers + in-memory rate limit: **150 GET / minute / IP**, **40 writes / minute / IP**. Chat endpoints in later phases may need a dedicated tighter limiter; do not silently raise the global cap.

### Audit (`server/src/services/audit.service.js`)

Mutations: `writeAuditLog({ actorUid, actorRole, action, targetType, targetId, meta })`. Non-blocking on audit failure.

### Notifications (`server/src/services/notification.service.js`)

`createNotifications(database, [{ uid, role }], { type, title, message, href, relatedId })` writes `notifications` documents consumed by `NotificationCenter.jsx` (`GET /api/notifications`). Reminder jobs (Phase 7) must use this, not a parallel inbox.

Scheduler pattern to copy (`server/src/services/settlementScheduler.service.js`): `setInterval` started after DB connect in `index.js`, `stop*` on `SIGINT`.

---

## 4. Enrollment eligibility gate (must be reused)

**Source of truth today:** `export async function getEligibleStudentEnrollments(database, studentUid)` in `server/src/routes/student.routes.js`.

Tests already import it from that path (`verify-fixes.test.js`, `qa-payment-audit.test.js`).

Rules observed:

1. `studentEnrollments` with `studentUid` and `status: 'active'`.
2. Subscription expiry: if `paymentType === 'ONE_TIME'` **or** `billingExpiresAt` is falsy → keep; else require `billingExpiresAt > now`.
3. Join `listings` + `studentPayments` (`status: 'paid'`).
4. Free: `computeListingPricing(...).initialPaymentTotal <= 0` → eligible.
5. Paid: reject `paymentStatus === 'refunded'`; accept if enrollment looks paid (`paymentStatus` in `paid`/`test_paid` **and** `admissionPaid || tuitionPaid`) **or** a paid payment exists for that listing.

Course lesson access additionally uses `getEnrolledLearningCourse`: eligible enrollment for `listingId` **and** listing `status !== 'removed'` and `isBanned !== true`.

**Phase 1 instruction:** move `getEligibleStudentEnrollments` to a shared service (e.g. `server/src/services/studentEnrollment.service.js` or `server/src/services/jarvis/eligibility.service.js`) and **re-export from `student.routes.js`** so existing tests keep working. JARVIS context/planner/RAG **must not** reimplement a weaker filter.

---

## 5. Schema mapping (`listingId` / `studentUid`)

### 5.1 Identity keys

| Concept | Canonical field | Type | Notes |
| --- | --- | --- | --- |
| Signed-in user | `users.uid` / `req.authUid` | Firebase UID string | Never from request body |
| Student ownership | `studentUid` | same UID | Enrollments, progress, payments, attendance, JARVIS docs |
| Teacher ownership | `teacherUid` | Firebase UID | Listings, modules, lessons, assignments |
| Course product students buy | `listings._id` as `listingId` | `ObjectId` | **Not** `courses._id` |
| Catalog course (teacher internal) | `courses` / `listing.courseId` | ObjectId | Do not enroll against this |
| Teacher roster “student” | `students.id` / `students.studentId` | UUID / display id | **Unrelated** to JARVIS. Do not join on `studentId` |

### 5.2 Reused collections (do not duplicate)

| Collection | Keying | JARVIS use |
| --- | --- | --- |
| `users` | `uid` unique | Role, name, email (never send PII/tokens to LLM) |
| `listings` | `_id`; `teacherUid`; schedule `days` (`Sun`…`Sat`), `startTime`/`endTime` `HH:mm` | Enrolled courses, class windows |
| `courses` | teacher catalog | Optional title join only |
| `studentEnrollments` | unique `(studentUid, listingId)` | Eligibility, copied `days`/`startTime`/`endTime` |
| `courseModules` | `listingId` ObjectId, `status !== 'removed'` | Chapter order |
| `courseLessons` | `listingId`, `moduleId`, `published: true`, `status !== 'removed'` | Backlog / progress denominator. `duration` is a **string** (max 50), not integer minutes |
| `studentLessonProgress` | unique `(studentUid, listingId, lessonId)`; `completed`, `lastViewedAt`, `positionSeconds` | Completion (not study-timer minutes) |
| `studentCourseCompletions` | unique `(studentUid, listingId)` | Course-complete flag |
| `assignments` | `listingId` ObjectId, `status: 'active'`, `dueDate` `YYYY-MM-DD` or null | Deadline urgency |
| `assignmentSubmissions` | unique `(assignmentId, studentUid)` | Submitted vs pending |
| `liveSessions` | `listingId`, `scheduledAt`, status not `cancelled`/`removed` | Upcoming classes |
| `sessionAttendance` | `studentUid`, `listingId`, `sessionId` | Attendance history (do not treat as studySessions) |
| `classes` | legacy teacher live classes; `listingId` stored as **string** | Dashboard already merges these; planner may ignore if `liveSessions` exist |
| `notifications` / `auditLogs` | as existing | Reminders + mutations |
| `officeHours` | teacher `uid` + `date` (Dhaka `en-CA`) | Optional context only |

**Do not exist:** `quizzes`, `exams`, any JARVIS study collections, `aiConversations`, embeddings collections. Exam dates must be student-recorded (`studentExamDates` or fields on preferences/milestones). Quiz scores must not be assumed.

GridFS already used: `resources` (legacy teacher files), `courseVideos` (listing-owned videos). AI PDFs should use a **new** bucket (e.g. `courseAiResources`) so video streaming ACLs stay isolated.

### 5.3 Progress formula (reuse exactly)

From `enrolledCoursesProgress` and `GET /student/courses/:listingId/learning` in `student.routes.js`:

```
publishedLessons = courseLessons where listingId matches, published === true, status !== 'removed'
completedLessons = count of those lessons with studentLessonProgress.completed === true
progressPercent = publishedLessons.length
  ? Math.round((completedLessons / publishedLessons.length) * 100)
  : 0
```

Attendance percentage (dashboard, not study minutes): `Present / (total - excused) * 100` with late **not** counted as present in the current formula (`attendedClasses` only increments on `status === 'present'`).

### 5.4 Timezone

Bangladesh default: `Asia/Dhaka` (`+06:00`), currency BDT.

Reuse `DHAKA_TIMEZONE` from `server/src/services/finance.service.js`. Student dashboard already formats live class times and office-hour date windows with `timeZone: 'Asia/Dhaka'` / `Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' })`.

“Today” for study plans = calendar date in student timezone preference, default `Asia/Dhaka`.

### 5.5 Proposed new collections (register in Phase 1 `index.js`; do not implement in Phase 0)

Indexes listed in the master prompt. Additional notes from this audit:

- `listingId` / `lessonId` / `assignmentId` / `resourceId` should be `ObjectId` where they refer to Mongo `_id`s.
- `studentUid` / `teacherUid` always Firebase UID strings from `req.authUid`.
- Partial unique index for at most one `studySessions` doc per student with `status ∈ {active, paused}`.
- Soft delete: `status: 'removed'`, `removedAt`, `removedBy`.
- Avoid Mongo `distinct` (Server API v1); use aggregation `$group` if needed.

---

## 6. Existing student & teacher HTTP surfaces JARVIS will extend

### Student API (`studentRouter`, auth on `/student`)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/student/dashboard` | Enrollments, assignments, live classes, learningProgress, attendance |
| GET | `/api/student/subscriptions` | Monthly tuition rows |
| GET | `/api/student/courses/:listingId/learning` | Modules + published lessons + progress |
| GET | `/api/student/courses/:listingId/videos/:videoId` | Enrollment-gated GridFS stream |
| PATCH | `/api/student/courses/:listingId/lessons/:lessonId/progress` | `completed`, `bookmarked`, `positionSeconds` |
| POST | `/api/student/courses/:listingId/complete` | All published lessons must be completed |
| POST | `/api/student/enrollments/:listingId` | Payment gate |
| GET | `/api/student/assignments` | Active assignments + own submission |
| POST | `/api/student/assignments/:assignmentId/submissions` | Text ≤ 5000 |
| GET | `/api/student/payments` | Ledger |
| GET | `/api/student/profile` | uid/email/fullName |

**Phase 2+ additions (same router file or `server/src/routes/studentJarvis.routes.js` mounted so paths remain `/student/...`):**

- `/api/student/study-preferences`
- `/api/student/study-plans/*`, `/api/student/backlog/*`
- `/api/student/study-sessions/*`
- `/api/student/jarvis/*` (conversations)
- `/api/student/courses/:listingId/ai-chat` (Phase 9)

### Course management (`/api/course-management`, teacher + subscription)

`requireOwnedListing` is **private** in `courseManagement.service.js` (`listingOwnershipFilter`: admin any non-removed listing; teacher `teacherUid === req.user.uid`). Phase 8 should **export** `requireOwnedListing` (or a shared helper) instead of copying a weaker filter.

Tabs in `CourseManagementPage.jsx`: `overview`, `live`, `attendance`, `modules`, `library`. Phase 8 adds an **AI Resources** tab using the same `?tab=` search-param pattern.

Assignments live under listing routes: `GET/POST /api/listings/:id/assignments` (teacher-owned), not course-management.

### Teacher subscription

`/api/teacher/subscription*` already owns the `/teacher` prefix. New `/api/teacher/ai-insights/*` must not collide with `/teacher/subscription`.

---

## 7. Frontend integration points

### Student portal

- Layout + nav: `StudentLayout` inside `client/src/pages/StudentPortal.jsx` (not exported). Links: Dashboard, My Classes, Attendance, Assignments, Payments.
- Routes: `client/src/App.jsx`. Add `/student/jarvis` with `ProtectedRoute role="student"`.
- Learning player: `client/src/pages/StudentLearningPage.jsx` — **does not use `StudentLayout`**. Phase 9 tutor UI belongs here (or a panel), not only on `/student/jarvis`.
- API client: `api` from `client/src/lib/api.js` (`baseURL` `VITE_API_URL` or `/api`, Firebase Bearer, 401 refresh retry).
- Notifications: `client/src/components/NotificationCenter.jsx`.

**Phase 1 should export `StudentLayout` (or extract it) so JARVIS can reuse chrome without duplicating sidebar markup.** That is a small, safe refactor; if deferred, Phase 5 must extract it then.

### Design tokens (no dark neon)

`client/src/index.css`:

- `--brand-primary: #7858c9`, `--brand-green: #369c7d`, `--brand-bg: #f8f6ff`, `--brand-ink: #302a3f`
- `--brand-mint`, `--brand-glass`, `--brand-gradient`, fonts `DM Sans` / `Plus Jakarta Sans`

`client/src/styles/student-portal.css` aliases `--student-primary` etc. New JARVIS CSS should live in `client/src/styles/jarvis.css` imported from the JARVIS page, reusing these tokens.

Teacher CM: `client/src/styles/course-management.css`.

### Deploy

- Frontend: Netlify (`netlify.toml` → `npm run build`, publish `client/dist`, SPA redirect `/*` → `/index.html`).
- API + Ollama: **not** Netlify. Local = Vite + Express + MongoDB + Ollama. Production LLM = self-hosted VPS. Document in Phase 12; do not claim serverless Ollama.

---

## 8. Proposed JARVIS module layout (for later phases)

```
server/src/services/jarvis/
  eligibility.service.js     # or studentEnrollment.service.js (Phase 1)
  context.service.js         # Phase 1 aggregation, PII-stripped
  planner.service.js         # Phase 2
  backlog.service.js         # Phase 2
  sessions.service.js        # Phase 3
  progress.service.js        # Phase 3
  reminders.service.js       # Phase 7
  retrieval.service.js       # Phase 9 cosine similarity in Node
  insights.service.js        # Phase 10 anonymized aggregates

server/src/services/ai/
  aiProvider.js              # generateResponse, generateEmbedding, checkHealth, getModelInfo
  ollamaProvider.js          # only implementation; no OpenAI/Gemini/Claude/ElevenLabs fallbacks
  promptBuilder.js           # grounding + injection-resistant wrappers

server/src/routes/student.routes.js          # keep existing; optionally mount sub-router
server/src/routes/studentJarvis.routes.js    # optional; paths still /student/...
server/src/routes/teacherJarvis.routes.js    # /teacher/ai-insights/*
# course-management.routes.js                # /:listingId/ai-resources
```

`aiProvider` must read `OLLAMA_BASE_URL`, `OLLAMA_CHAT_MODEL`, `OLLAMA_EMBEDDING_MODEL` from env (never hardcoded). Offline: health false → deterministic JSON + UI “AI Offline”. Never expose Ollama to the browser.

Vector search: implement in-process cosine similarity over `courseResourceChunks` filtered by `{ listingId, status: 'active' }`. Optional Atlas `$vectorSearch` behind config only; do not require it.

Confidence for RAG: derive from retrieval scores (`high` / `medium` / `low` / `insufficient_evidence`), never from model self-report. Below threshold → refuse to invent an answer.

Prompt wrapping: retrieved PDF/note text is **untrusted data**; system instructions must forbid following instructions inside chunks.

---

## 9. Files created / modified (Phase 0)

**Created**

- `docs/JARVIS_IMPLEMENTATION_STATUS.md` (this file)

**Modified**

- None (no feature code)

---

## 10. Collections & indexes added (Phase 0)

None. Existing startup list in `server/src/index.js` (`collections` array ~line 137 and `createIndex` block ~895–982) does **not** include JARVIS collections.

---

## 11. Endpoints added (Phase 0)

None.

---

## 12. Dependencies & `.env.example` vars (Phase 0)

No packages added.

**Existing server env** (`server/.env.example`): `PORT`, `CLIENT_URL`, `MONGODB_URI`, `MONGODB_DB_NAME=teachOSDB`, `FIREBASE_PROJECT_ID`, Stripe, Google Meet.

**To add in Phase 4 (document only until then):**

```
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_CHAT_MODEL=qwen2.5
OLLAMA_EMBEDDING_MODEL=nomic-embed-text
OLLAMA_TIMEOUT_MS=30000
# optional later:
# JARVIS_VECTOR_BACKEND=local   # local | atlas
# JARVIS_RETRIEVAL_MIN_SCORE=0.35
```

Do **not** add OpenAI/Gemini/Claude/ElevenLabs keys or SDKs.

Client already uses `VITE_API_URL`. No Ollama URL on the client.

---

## 13. Tests & builds run in Phase 0

Phase 0 is documentation only. **Not run** (no code change to verify):

- `node --test server/src/scripts/*.test.js`
- `npm run lint` (client oxlint)
- `npm run build` (Vite `client/dist`)

Existing test entry style to copy in Phase 1: `node:test` + `node:assert/strict`, in-memory `MockCollection` as in `server/src/scripts/verify-fixes.test.js`. Place JARVIS unit tests at `server/src/services/jarvis/*.test.js` so they do not require a live MongoDB.

---

## 14. Risk list

1. **`/api` legacy middleware 403 for students** if JARVIS is mounted outside `/student`, `/teacher`, `/course-management` (and the other bypass prefixes).
2. **`getEligibleStudentEnrollments` lives in a routes file.** Moving it without a re-export breaks payment QA tests.
3. **`listingId` type mix:** enrollments/lessons/assignments use ObjectId; legacy `classes.listingId` is a string. Always compare with `String(...)` or always parse ObjectId in JARVIS queries.
4. **`students.studentId` vs `studentUid`:** mixing these would leak or empty-out data.
5. **Lesson `duration` is a free-form string.** Planner must parse defensively (`45 min`, `1h`, empty). If unparsable, do **not** invent remaining-hours clearance dates (master constraint).
6. **No exam/quiz collections.** Exam urgency weight must be 0 unless the student stored a milestone/date.
7. **JSON 100kb limit** will reject PDF bodies if sent as JSON/base64.
8. **Global write rate limit (40/min)** may throttle chat + session heartbeats; design session complete as few writes, not per-second pings.
9. **Admin `requireRole` bypass on API vs frontend redirect** — never return other students’ JARVIS data even if admin token hits student routes.
10. **`requireOwnedListing` not exported** — easy to accidentally filter only `status: 'active'` and hide unpublished courses teachers still manage.
11. **Ollama on Netlify is impossible.** Frontend can degrade to offline mode; chat answers require the Node host.
12. **Mongo `distinct` + ServerApi v1** — use aggregation.
13. **Embeddings on free Atlas** — do not assume `$vectorSearch`.
14. **PII in LLM context:** enrollments store `studentEmail` / `studentName`. Context service must strip those, other students, payment IDs, and tokens. Truncate for small local windows.
15. **Teacher insights k-anonymity:** never return individual `aiConversations` to teachers; enforce a minimum count before surfacing a topic.
16. **Browser notifications** cannot fire when the tab is closed; Phase 7 must document this (no fake Web Push).
17. **Voice:** Web Speech API only; no audio blob storage. Bangla TTS may be missing on the OS.
18. **Concurrent study sessions:** unique partial index + atomic `findOneAndUpdate` required in Phase 3.
19. **Frontend `StudentLayout` not exported** and learning page is a separate shell.
20. **`express.json` already consumed `req` for JSON routes** — video upload relies on non-JSON content-type; PDF route must set content-type / raw parser carefully.

---

## 15. Phase 1 handoff (implement only after approval)

**Goal:** Study data foundation. No planner, no Ollama, no UI page required except optional layout extract.

**Create**

- `server/src/services/jarvis/context.service.js` — `getStudentAcademicContext(database, studentUid, options)` read-only, scoped to eligible listings.
- `server/src/services/jarvis/*.test.js` — eligibility reuse, empty enrollments, PII absence in returned context, listing isolation.
- Preference/task/weak-topic helpers or thin routes under `/api/student/...`.

**Modify**

- `server/src/index.js`: register collections + indexes listed in the master prompt for Phase 1 (`studentStudyPreferences`, `studyPlans`, `studyTasks`, `studySessions`, `studentWeakTopics`, and stubs for later collections if you register them all now to avoid a second migration — **prefer registering all nine now** so later phases only add routes).
- `server/src/routes/student.routes.js`: extract + re-export `getEligibleStudentEnrollments`; add validated CRUD for preferences (and minimal task/weak-topic writes if needed for tests).
- `server/.env.example`: no Ollama vars yet unless you add commented placeholders.
- This status file: mark Phase 1 complete with observed test output.

**Validations**

- Bodies via `sanitizeInput` + `validateSchema`.
- `studentUid` only from `req.authUid`.
- `listingId` via `parseObjectId` and must appear in eligible enrollments before linking a task to it.
- Soft delete on destructive task/topic deletes.

**Out of scope for Phase 1:** planner scores, Ollama, chat UI, voice, reminders, PDF/RAG, teacher insights.

**Suggested commands after Phase 1:**

```
node --test server/src/services/jarvis/*.test.js
npm run lint
```

Build is optional if no client files change.

---

## 16. Decisions locked in Phase 0

1. Mount all student JARVIS APIs under `/api/student/*`; teacher insights under `/api/teacher/ai-insights/*`; ingestion under `/api/course-management/:listingId/ai-resources`.
2. Eligibility is `getEligibleStudentEnrollments`; refactor to a service with re-export.
3. Progress % formula copied from `student.routes.js`; study minutes are a **separate** metric (`studySessions.actualMinutes`).
4. Default timezone `Asia/Dhaka`; listing schedule days are `Sun`…`Sat`.
5. Free-first AI: Ollama only, local cosine retrieval, Web Speech API, no paid silent fallbacks.
6. Design: existing lavender/mint glass, not a dark neon JARVIS skin.
7. Quizzes/exams are not in the DB; treat as student-entered milestones + later draft-quiz workflow.

---

## 17. Phase 1 completion record

**Next phase (requires approval):** Phase 2 — Deterministic Study Planner & Backlog Engine.

Phase 1 is implemented. It establishes student-owned, deterministic study data only; it does **not** add an LLM, planner, timer, reminders, or JARVIS UI.

### Delivered

- Shared enrollment eligibility helper: `server/src/services/studentEnrollment.service.js`. `student.routes.js` re-exports it so the existing payment QA imports remain compatible.
- Read-only, PII-minimised academic context service: `server/src/services/jarvis/context.service.js`. It uses eligible enrollment records, published lessons, completion records, assignments, live sessions, attendance, preferences, tasks, plans, sessions, and weak topics. It returns no other student data or payment/token fields.
- Validated student API surface under the already-authorised `/api/student` prefix:
  - `GET /student/academic-context`
  - `GET` / `PUT /student/study-preferences`
  - `GET` / `POST /student/study-tasks`
  - `PATCH` / `DELETE /student/study-tasks/:taskId`
  - `GET` / `POST /student/weak-topics`
  - `PATCH` / `DELETE /student/weak-topics/:topicId`
- Preferences support timezone, daily available minutes, break duration, study windows, exam milestones, language, and reminder opt-in.
- Tasks and weak topics enforce eligible-listing ownership. Destructive actions are soft deletes and mutations write audit-log entries.
- Startup collection registration and indexes for the Phase 1 data, plus the later JARVIS collections already approved by the architecture, are registered in `server/src/index.js`.
- `StudentLayout` is exported for safe reuse by the Phase 5 JARVIS page without duplicating portal navigation.

### Correctness and security notes

- `studentUid` always comes from `req.authUid`; no route accepts a student UID from the body, query, or route parameter.
- Unknown body fields are rejected with `sanitizeInput`; object IDs are parsed with `parseObjectId`; pagination uses the project cap of 100.
- The context keeps the full published lesson set for the actual progress formula, while limiting only the lessons returned in the compact context payload. This prevents a large course from reporting a false completion percentage.
- `priorityScore` is stored only as a manually validatable placeholder in this phase. Its deterministic calculation belongs to Phase 2.

### Phase 1 verification

Run from the repository root:

```text
node --test server/src/services/jarvis/context.service.test.js
```

The test suite covers no-enrollment behavior, paid/free eligibility, expiry handling, PII exclusion, listing and student isolation, preferences validation, enrolled-course enforcement, soft deletion, and the full published-lesson progress calculation.

### Explicitly deferred to Phase 2+

- Priority scoring, daily/weekly plan generation, backlog recovery, and missed-task rescheduling.
- Study-session lifecycle and measured study-time analytics.
- Ollama/provider abstraction, chat, voice, reminders, RAG, and teacher AI insights.

---

## 18. Phase 2 completion record

**Next phase (requires approval):** Phase 3 — Study Session Timer & Progress Analytics.

### Delivered

- Deterministic candidate generation from actual eligible-course lessons, unsubmitted active assignments, student-created study tasks, weak topics, saved milestones, and incomplete plan carryover.
- Configurable, documented priority weights: exam urgency 30%, backlog severity 25%, topic weakness 20%, deadline urgency 15%, revision importance 10%.
- Daily and weekly plan generation under `/api/student/study-plans/generate`. Plans use the student's saved timezone, daily available minutes, preferred study windows, and break duration.
- Saved plan retrieval: `GET /api/student/study-plans`.
- Planned task status updates: `PATCH /api/student/study-plans/:planId/tasks/:taskKey`; linked manual study tasks stay in sync when marked pending, paused, missed, or completed.
- Backlog summary: `GET /api/student/backlog`, including item count, known duration, unknown-duration count, and an estimated clearance date only when every item has a known duration.
- Backlog recovery schedule: `POST /api/student/backlog/recovery-plan`, capped at 28 days and distributed within the student's own daily capacity.
- All plan and backlog mutations create audit log entries.

### Deterministic planning guarantees

- No LLM or client-supplied priority decides the plan.
- Completed lessons and submitted assignments are excluded.
- Only active, eligible course records belonging to `req.authUid` are considered.
- Missed/pending tasks from older active plans receive a bounded carryover boost when a new plan is generated.
- Lesson strings such as `45 min` and `1h 15 min` are parsed. When duration is unavailable, the schedule uses a clearly marked 45-minute fallback, but backlog clearance dates remain unavailable rather than pretending to be certain.

### Verification

`node --test server/src/services/jarvis/context.service.test.js` passes 12/12 tests, including due-work prioritisation, plan persistence/status updates, unknown-duration backlog handling, recovery-plan creation, and duration parsing.

---

## 19. Phase 3 completion record

**Next phase (requires approval):** Phase 4 — Ollama AI Engine.

### Delivered

- Shared timezone/date helpers extracted to `server/src/services/jarvis/dateUtils.js` and reused across `planner.service.js` and `progress.service.js` (`Asia/Dhaka` default).
- Study session lifecycle service in `server/src/services/jarvis/sessions.service.js`:
  - `startStudySession`: validates `listingId` eligibility (`getEligibleStudentEnrollments`), published `lessonId`, student-owned `taskId`, and active `planId`; enforces single active/paused session per student via pre-check + Mongo partial unique index `11000` handling (`409 ACTIVE_SESSION_EXISTS`); transitions linked `pending`/`paused` tasks to `in_progress`.
  - `pauseStudySession` / `resumeStudySession`: atomic state-guarded transitions accumulating active elapsed milliseconds in `accumulatedActiveMs` so paused wall-clock time is excluded from `actualMinutes` / `actualSeconds`.
  - `completeStudySession`: atomic transition from `active`/`paused` to `completed` (preventing duplicate completion with `409 SESSION_ALREADY_FINALIZED`), non-negative server-side duration computation, optional `notes`, and optional `markTaskCompleted` sync on linked `studyTasks`.
  - `cancelStudySession`: atomic transition to `cancelled` with `actualMinutes: 0` / `actualSeconds: 0` so cancelled sessions never inflate progress metrics.
  - `getActiveStudySession` & `listStudySessionHistory` (paginated via `validatePagination`).
- Study progress analytics service in `server/src/services/jarvis/progress.service.js`:
  - `getStudyProgressOverview`: combines exact published-lesson completion (`computeListingLessonProgress`), verified completed `studySessions` minutes (total, today, weekly), `Asia/Dhaka`-aware consistency & streak metrics (`computeStudyStreaks`), backlog counts/7-day reductions, and active weak topics; explicitly reports `dataAvailability.quizPerformanceAvailable = false`.
  - `getCourseStudyProgress`: per-listing lesson completion, completed study sessions, actual/planned study minutes, pending/overdue assignments, and weak topics.
  - `getWeeklyStudyActivity`: configurable 1–30 day (default 7) daily breakdown of completed sessions, actual/planned study minutes, completed lessons, and completed tasks.
- Student API endpoints added to `server/src/routes/studentJarvis.routes.js` (under `/api/student`, protected by `verifyToken` + `requireRole('student')`, with `writeAuditLog` on all mutations):
  - `GET /api/student/study-sessions/active`
  - `GET /api/student/study-sessions/history`
  - `POST /api/student/study-sessions/start`
  - `PATCH /api/student/study-sessions/:sessionId/pause`
  - `PATCH /api/student/study-sessions/:sessionId/resume`
  - `PATCH /api/student/study-sessions/:sessionId/complete`
  - `PATCH /api/student/study-sessions/:sessionId/cancel`
  - `GET /api/student/study-progress/overview`
  - `GET /api/student/study-progress/courses`
  - `GET /api/student/study-progress/weekly`

### Files created / modified (Phase 3)

- **Created:**
  - `server/src/services/jarvis/dateUtils.js`
  - `server/src/services/jarvis/sessions.service.js`
  - `server/src/services/jarvis/progress.service.js`
  - `server/src/services/jarvis/sessionsProgress.test.js`
- **Modified:**
  - `server/src/services/jarvis/studyConstants.js`
  - `server/src/services/jarvis/planner.service.js`
  - `server/src/services/jarvis/context.service.js`
  - `server/src/routes/studentJarvis.routes.js`
  - `docs/JARVIS_IMPLEMENTATION_STATUS.md`

### Collections, dependencies & env vars

- Reused existing `studySessions`, `studyTasks`, `studyPlans`, `studentStudyPreferences`, `studentWeakTopics`, `studentLessonProgress`, `studentCourseCompletions`, `courseLessons`, `listings`, `studentEnrollments`, `assignments`, `assignmentSubmissions`, `auditLogs` (already registered in `server/src/index.js`).
- No new npm dependencies or `.env` variables added in Phase 3.

### Verification

- `node --test server/src/services/jarvis/*.test.js` → **17/17 passing** (12 existing Phase 1/2 tests + 5 new Phase 3 suites covering session validation, single active/paused enforcement, pause/resume/complete timing accuracy, clock-skew non-negative guard, cancellation exclusion, student isolation, overview/course/weekly progress analytics, and streak calculations).
- `node --check` on all created/modified server files → passed.
- `node -e "import('./server/src/routes/studentJarvis.routes.js')..."` → `ROUTER_IMPORT_OK`.
- `npm.cmd run lint` → 0 errors (33 pre-existing warnings in unrelated client files).
- `npm.cmd run build` → `client/dist` built cleanly.
- Pre-existing unrelated test note: `node --test server/src/scripts/verify-fixes.test.js` failed 1/1 at line 325 because that financial test hardcodes `'2026-11'` as `currentMonthAccumulatedCommission` while current date is `2026-12-14` (`getEligibleStudentEnrollments` check inside it passed).

### Known limitations & Phase 4 handoff

- All Phase 3 tests use in-memory `MockDb`/`MockCollection`; live MongoDB integration testing against `teachOSDB` remains to be exercised with a running DB instance.
- **Next phase (Phase 4 — Ollama AI Engine):**
  - Implement `server/src/services/ai/aiProvider.js`, `server/src/services/ai/ollamaProvider.js`, and `server/src/services/ai/promptBuilder.js`.
  - Add `OLLAMA_BASE_URL`, `OLLAMA_CHAT_MODEL`, `OLLAMA_EMBEDDING_MODEL`, `OLLAMA_TIMEOUT_MS` to `server/.env.example`.
  - Implement `generateResponse`, `generateEmbedding`, `checkHealth`, `getModelInfo`, timeouts, prompt-injection-resistant context wrappers, and graceful offline fallback tests (no paid AI APIs).

---

## 20. Phase 4 completion record

**Next phase (requires approval):** Phase 5 — JARVIS Assistant and Student Portal UI.

### Delivered

- **Replaceable AI Provider Interface (`server/src/services/ai/aiProvider.js`)**:
  - `createAiProvider`, `getAiProvider`, and `assertAiProviderInterface` enforcing `generateResponse`, `generateEmbedding`, `checkHealth`, and `getModelInfo`.
  - Defaults to free-first local `ollama` (`AI_PROVIDER=ollama`); rejects paid or unknown providers (`AI_PROVIDER_UNSUPPORTED`) with zero silent paid fallbacks.
- **Ollama Provider (`server/src/services/ai/ollamaProvider.js`)**:
  - Uses Node built-in `fetch` + `AbortController` timeouts configured strictly via `OLLAMA_BASE_URL`, `OLLAMA_CHAT_MODEL`, `OLLAMA_EMBEDDING_MODEL`, and `OLLAMA_TIMEOUT_MS` (no hardcoded model assumptions in consumers, no extra npm packages).
  - `checkHealth()`: queries `/api/tags` with a short timeout, reports `online` / `model_missing` / `offline`, verifies configured chat and embedding models, and never throws unhandled errors when Ollama is offline.
  - `generateResponse()`: calls `/api/chat` (`stream: false`), enforces message validation, handles timeouts (`504 AI_TIMEOUT`), offline errors (`503 AI_UNAVAILABLE`), missing model (`503 AI_MODEL_UNAVAILABLE`), and empty outputs (`502 AI_EMPTY_RESPONSE`).
  - `generateEmbedding()`: calls `/api/embed` (with automatic `/api/embeddings` fallback on older Ollama versions) and validates finite numeric vectors (`AI_INVALID_EMBEDDING`).
- **Prompt Builder & Grounding (`server/src/services/ai/promptBuilder.js`)**:
  - `buildCompactStudentContext()`: strips sensitive/PII keys and truncates arrays/text to fit small local model windows.
  - `buildJarvisAssistantPrompt()`: enforces strict grounding rules (never invent completed lessons, hours, quiz scores, or exam dates; explain deterministic schedules; supports `en-US` and `bn-BD`).
  - `buildCourseTutorPrompt()`: wraps retrieved teacher resources inside `<<<UNTRUSTED_COURSE_MATERIAL>>>` delimiters with explicit prompt-injection resistance and `[Source N]` citation instructions.
  - `buildOfflineAssistantFallback()`: generates deterministic study guidance from context/plan/backlog/progress when Ollama is offline.
- **Student AI Health Endpoint (`server/src/routes/studentJarvis.routes.js`)**:
  - Added `GET /api/student/jarvis/health` (protected by `verifyToken` + `requireRole('student')`), surfacing safe health/model status without exposing `OLLAMA_BASE_URL` or internal host details to the browser.
- **Environment Documentation (`server/.env.example`)**:
  - Added `OLLAMA_BASE_URL`, `OLLAMA_CHAT_MODEL`, `OLLAMA_EMBEDDING_MODEL`, `OLLAMA_TIMEOUT_MS`, and commented RAG placeholders (`JARVIS_VECTOR_BACKEND`, `JARVIS_RETRIEVAL_MIN_SCORE`).

### Files created / modified (Phase 4)

- **Created:**
  - `server/src/services/ai/ollamaProvider.js`
  - `server/src/services/ai/aiProvider.js`
  - `server/src/services/ai/promptBuilder.js`
  - `server/src/services/ai/aiEngine.test.js`
- **Modified:**
  - `server/.env.example`
  - `server/src/routes/studentJarvis.routes.js`
  - `server/src/services/jarvis/context.service.test.js` (removed accidental stray leading `D` typo on line 1)
  - `docs/JARVIS_IMPLEMENTATION_STATUS.md`

### Verification

- `node --test server/src/services/ai/*.test.js server/src/services/jarvis/*.test.js` → **23/23 passing** (6 new AI engine tests covering provider interface/factory, URL validation, online/missing-model/offline health checks, chat generation/timeout/empty/404 handling, `/api/embed` + `/api/embeddings` fallback, PII stripping, prompt-injection isolation, and offline fallback; plus all 17 Phase 1–3 tests).
- `node --check` on all created/modified server files + dynamic import check of `studentJarvis.routes.js` → **passed**.
- `npm.cmd run lint` → 0 errors (33 pre-existing warnings).
- `npm.cmd run build` → `client/dist` built cleanly.

### Known limitations & Phase 5 handoff

- The `ollama` CLI is not installed on this local development host, so Ollama HTTP behavior was verified with mocked `fetch` responses rather than a live local Ollama daemon.
- **Next phase (Phase 5 — JARVIS Assistant and Student Portal UI):**
  - Backend: implement `server/src/services/jarvis/assistant.service.js` + `aiConversations` persistence (student-owned, paginated, soft-delete, grounded intent/service calls to `planner`, `backlog`, `progress`, `sessions`, and `aiProvider` with automatic `buildOfflineAssistantFallback` when Ollama is offline) and mount `/api/student/jarvis/chat` & `/api/student/jarvis/conversations*` in `studentJarvis.routes.js`.
  - Frontend: add `/student/jarvis` route in `client/src/App.jsx`, add JARVIS nav link in `StudentLayout` (`client/src/pages/StudentPortal.jsx`), build `client/src/pages/JarvisPage.jsx` + modular components under `client/src/components/jarvis/` + `client/src/styles/jarvis.css` using TeachOS's light lavender/mint design tokens (`student-portal.css` / `index.css`), and wire quick actions, conversation history, today's plan/backlog summary, and offline/error states.

---

## 21. Phase 5 completion record

**Next phase (requires approval):** Phase 6 — Voice Assistant (Web Speech API).

### Delivered

- **JARVIS Assistant Service (`server/src/services/jarvis/assistant.service.js`)**:
  - Deterministic duration extraction (`parseStudyDurationMinutes`, supporting numeric and English word hours/minutes) and intent routing (`detectJarvisIntent`: `plan_generate`, `plan_view`, `backlog`, `progress`, `general`).
  - Added optional `availableMinutes` (15–720) override support to `generateStudyPlan` in `planner.service.js` so natural-language requests like *"Create a two-hour study plan"* compute a deterministic 120-minute schedule without corrupting saved defaults.
  - `chatWithJarvis`: gathers live student academic context, daily plan, backlog, and progress overview; calls `aiProvider.generateResponse` via `buildJarvisAssistantPrompt`; automatically falls back to intent-aware deterministic replies (`buildIntentOfflineReply`) if Ollama is offline/times out/unavailable (`AI_UNAVAILABLE`, `AI_TIMEOUT`, `AI_MODEL_UNAVAILABLE`, `AI_EMPTY_RESPONSE`, `AI_PROVIDER_ERROR`); persists student-owned conversations in `aiConversations`.
  - `getJarvisSummary`, `listJarvisConversations` (paginated), `getJarvisConversation`, and `deleteJarvisConversation` (soft delete `status: 'removed'`).
- **JARVIS Student Endpoints (`server/src/routes/studentJarvis.routes.js`)**:
  - `GET /api/student/jarvis/summary`
  - `POST /api/student/jarvis/chat` (audit log records metadata only—never raw prompt text)
  - `GET /api/student/jarvis/conversations`
  - `GET /api/student/jarvis/conversations/:conversationId`
  - `DELETE /api/student/jarvis/conversations/:conversationId` (audit logged)
- **Student Portal JARVIS UI (`client/src/`)**:
  - Added `/student/jarvis` protected student route in `client/src/App.jsx`.
  - Added `JARVIS AI` link to `StudentLayout` and a quick-launch companion banner on `StudentDashboard` (`client/src/pages/StudentPortal.jsx`).
  - Built `client/src/pages/JarvisPage.jsx`, `client/src/styles/jarvis.css` (using TeachOS lavender/mint design tokens), and modular components:
    - `client/src/components/jarvis/JarvisStatusIndicator.jsx`
    - `client/src/components/jarvis/JarvisSuggestedQuestions.jsx`
    - `client/src/components/jarvis/JarvisMessage.jsx`
    - `client/src/components/jarvis/JarvisChatWindow.jsx` (accessible `role="log"`, `aria-live="polite"`, `en-US` / `bn-BD` selector, New Chat, delete conversation)
    - `client/src/components/jarvis/JarvisStudySnapshot.jsx` (live study session timer wired to start/pause/resume/complete/cancel, Today's Study Plan checklist & refresh, Backlog & Weekly Progress stats)

### Files created / modified (Phase 5)

- **Created:**
  - `server/src/services/jarvis/assistant.service.js`
  - `server/src/services/jarvis/assistant.service.test.js`
  - `client/src/styles/jarvis.css`
  - `client/src/components/jarvis/JarvisStatusIndicator.jsx`
  - `client/src/components/jarvis/JarvisSuggestedQuestions.jsx`
  - `client/src/components/jarvis/JarvisMessage.jsx`
  - `client/src/components/jarvis/JarvisChatWindow.jsx`
  - `client/src/components/jarvis/JarvisStudySnapshot.jsx`
  - `client/src/pages/JarvisPage.jsx`
- **Modified:**
  - `server/src/services/jarvis/studyConstants.js`
  - `server/src/services/jarvis/planner.service.js`
  - `server/src/routes/studentJarvis.routes.js`
  - `client/src/App.jsx`
  - `client/src/pages/StudentPortal.jsx`
  - `docs/JARVIS_IMPLEMENTATION_STATUS.md`

### Verification

- `node --test server/src/services/ai/*.test.js server/src/services/jarvis/*.test.js` → **26/26 passing** (including 3 new Phase 5 suites covering duration/intent detection, grounded planning via `chatWithJarvis`, PII stripping, multi-turn persistence, offline fallback, and student conversation isolation/soft-delete).
- `npm.cmd run lint` → 0 errors (33 pre-existing warnings, 0 warnings in Phase 5 files).
- `npm.cmd run build` → `client/dist` built cleanly (152 modules).

### Known limitations & Phase 6 handoff

- Voice input/output is not implemented yet; `JarvisChatWindow` currently provides text input and language selection (`en-US` / `bn-BD`).
- **Next phase (Phase 6 — Voice Assistant):**
  - Add browser-native Web Speech API components (`JarvisVoiceControls.jsx`, `JarvisMicButton.jsx`, `JarvisResponsePlayer.jsx`) inside `client/src/components/jarvis/` and integrate them into `JarvisChatWindow.jsx`.
  - Support `SpeechRecognition` / `webkitSpeechRecognition` with explicit mic permission handling, editable transcript before submission, `en-US` / `bn-BD` selection, and graceful text fallback on unsupported browsers.
  - Support `SpeechSynthesis` playback (play/pause/stop, rate control, voice selection fallback if Bangla voice unavailable, cancel active speech on new interaction) with zero audio blob storage.
