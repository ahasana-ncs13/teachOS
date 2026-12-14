import { useEffect, useState } from 'react'
import { FiCheck, FiPause, FiPlay, FiRefreshCw, FiSquare } from 'react-icons/fi'

function formatDuration(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0))
  const hrs = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export default function JarvisStudySnapshot({
  summary,
  busyAction,
  onGeneratePlan,
  onTogglePlannedTask,
  onStartSession,
  onPauseSession,
  onResumeSession,
  onCompleteSession,
  onCancelSession,
}) {
  const [tickNow, setTickNow] = useState(() => Date.now())
  const activeSession = summary?.activeSession || null
  const isRunning = activeSession?.status === 'active'

  useEffect(() => {
    if (!isRunning) return undefined
    const id = setInterval(() => setTickNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [isRunning])

  const liveSeconds = (() => {
    if (!activeSession) return 0
    if (activeSession.status !== 'active') return activeSession.actualSeconds || 0
    const anchor = activeSession.lastResumedAt || activeSession.startedAt
    const syncedAt = activeSession.updatedAt || activeSession.startedAt
    const extra = anchor ? Math.max(0, Math.floor((tickNow - new Date(syncedAt).getTime()) / 1000)) : 0
    return (activeSession.actualSeconds || 0) + extra
  })()

  const todayPlan = summary?.todayPlan || null
  const backlog = summary?.backlog || null
  const progress = summary?.progressOverview || null
  const recommended = summary?.recommendedTask || null

  return (
    <aside className="jarvis-side-stack" aria-label="Study plan and progress snapshot">
      <section className="jarvis-card">
        <header className="jarvis-card-head">
          <h3>Study Session Timer</h3>
        </header>
        <div className="jarvis-side-body">
          {activeSession ? (
            <div className="jarvis-session-box">
              <small style={{ color: '#5842b8', fontWeight: 700 }}>
                {activeSession.status === 'active' ? 'Session running' : 'Session paused'}
                {activeSession.courseName ? ` · ${activeSession.courseName}` : ''}
              </small>
              <div className="jarvis-session-timer">{formatDuration(liveSeconds)}</div>
              {activeSession.lessonTitle && (
                <small style={{ color: 'var(--student-muted)' }}>{activeSession.lessonTitle}</small>
              )}
              <div className="jarvis-session-actions">
                {activeSession.status === 'active' ? (
                  <button type="button" className="jarvis-btn" disabled={busyAction} onClick={() => onPauseSession(activeSession._id)}>
                    <FiPause /> Pause
                  </button>
                ) : (
                  <button type="button" className="jarvis-btn" disabled={busyAction} onClick={() => onResumeSession(activeSession._id)}>
                    <FiPlay /> Resume
                  </button>
                )}
                <button type="button" className="jarvis-btn mint" disabled={busyAction} onClick={() => onCompleteSession(activeSession._id)}>
                  <FiCheck /> Complete
                </button>
                <button type="button" className="jarvis-btn" disabled={busyAction} onClick={() => onCancelSession(activeSession._id)}>
                  <FiSquare /> Cancel
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              <small style={{ color: 'var(--student-muted)' }}>
                {recommended
                  ? `Recommended first: ${recommended.title} (${recommended.courseName || 'Course'})`
                  : 'Start a timed study session to log verified study minutes.'}
              </small>
              <button
                type="button"
                className="jarvis-btn primary"
                disabled={busyAction}
                onClick={() => onStartSession(recommended)}
              >
                <FiPlay /> {recommended ? 'Start Recommended Session' : 'Start Focus Session'}
              </button>
            </div>
          )}
        </div>
      </section>

      <section className="jarvis-card">
        <header className="jarvis-card-head">
          <h3>Today&apos;s Study Plan</h3>
          <button
            type="button"
            className="jarvis-btn"
            style={{ minHeight: 28, padding: '0 9px' }}
            disabled={busyAction}
            onClick={onGeneratePlan}
          >
            <FiRefreshCw /> {todayPlan ? 'Refresh' : 'Generate'}
          </button>
        </header>
        <div className="jarvis-side-body">
          {todayPlan?.tasks?.length ? (
            <div className="jarvis-plan-list">
              {todayPlan.tasks.slice(0, 5).map((task) => {
                const done = task.status === 'completed'
                return (
                  <div key={task.key} className={`jarvis-plan-item ${done ? 'is-completed' : ''}`}>
                    <div className="jarvis-plan-item-info">
                      <strong>{task.title}</strong>
                      <small>
                        {task.courseName || 'Study'} · {task.estimatedMinutes} min
                        {task.startTime && task.endTime ? ` (${task.startTime}–${task.endTime})` : ''}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="jarvis-icon-btn"
                      aria-label={done ? `Mark ${task.title} pending` : `Mark ${task.title} completed`}
                      title={done ? 'Mark pending' : 'Mark completed'}
                      disabled={busyAction}
                      onClick={() => onTogglePlannedTask(todayPlan._id, task.key, done ? 'pending' : 'completed')}
                    >
                      <FiCheck />
                    </button>
                  </div>
                )
              })}
            </div>
          ) : (
            <small style={{ color: 'var(--student-muted)' }}>
              No active daily plan yet. Click Generate or ask JARVIS to build one.
            </small>
          )}
        </div>
      </section>

      <section className="jarvis-card">
        <header className="jarvis-card-head">
          <h3>Backlog &amp; Weekly Progress</h3>
        </header>
        <div className="jarvis-side-body">
          <div className="jarvis-stat-row">
            <div className="jarvis-mini-stat">
              <small>Backlog items</small>
              <strong>{backlog?.totalItems ?? 0}</strong>
            </div>
            <div className="jarvis-mini-stat">
              <small>Course progress</small>
              <strong>{progress?.lessons?.overallProgressPercent ?? 0}%</strong>
            </div>
            <div className="jarvis-mini-stat">
              <small>Weekly study</small>
              <strong>{progress?.studyTime?.weeklyActualMinutes ?? 0}m</strong>
            </div>
            <div className="jarvis-mini-stat">
              <small>Streak</small>
              <strong>{progress?.consistency?.currentStreakDays ?? 0}d</strong>
            </div>
          </div>
          {backlog?.expectedClearanceDate ? (
            <small style={{ color: 'var(--student-muted)' }}>
              Estimated backlog clearance: {backlog.expectedClearanceDate}
            </small>
          ) : backlog?.unknownDurationCount > 0 ? (
            <small style={{ color: 'var(--student-muted)' }}>
              {backlog.unknownDurationCount} item(s) lack lesson duration, so clearance date is not estimated.
            </small>
          ) : null}
        </div>
      </section>
    </aside>
  )
}
