import { useCallback, useEffect, useState } from 'react'
import { FiMessageSquare, FiTrash2 } from 'react-icons/fi'
import JarvisChatWindow from '../components/jarvis/JarvisChatWindow'
import JarvisStatusIndicator from '../components/jarvis/JarvisStatusIndicator'
import JarvisStudySnapshot from '../components/jarvis/JarvisStudySnapshot'
import { api } from '../lib/api'
import { StudentLayout } from './StudentPortal'
import '../styles/jarvis.css'

export default function JarvisPage() {
  const [summary, setSummary] = useState(null)
  const [conversations, setConversations] = useState([])
  const [activeConversation, setActiveConversation] = useState(null)
  const [draft, setDraft] = useState('')
  const [language, setLanguage] = useState('en-US')
  const [loading, setLoading] = useState(true)
  const [loadingConversation, setLoadingConversation] = useState(false)
  const [sending, setSending] = useState(false)
  const [busyAction, setBusyAction] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reloadTick, setReloadTick] = useState(0)

  const loadWorkspace = useCallback(() => {
    setLoading(true)
    setReloadTick((tick) => tick + 1)
  }, [])

  useEffect(() => {
    let active = true
    Promise.all([
      api.get('/student/jarvis/summary'),
      api.get('/student/jarvis/conversations', { params: { page: 1, limit: 20 } }),
    ]).then(([summaryRes, convRes]) => {
      if (!active) return
      const loadedSummary = summaryRes.data.summary || null
      setSummary(loadedSummary)
      if (loadedSummary?.preferences?.language) {
        setLanguage(loadedSummary.preferences.language)
      }
      setConversations(convRes.data.conversations || [])
      setError('')
    }).catch((requestError) => {
      if (!active) return
      setError(requestError.response?.data?.message || 'Could not load PROTTOY AI.')
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [reloadTick])

  const refreshSummary = useCallback(async () => {
    const { data } = await api.get('/student/jarvis/summary')
    setSummary(data.summary || null)
  }, [])

  const refreshConversations = useCallback(async () => {
    const { data } = await api.get('/student/jarvis/conversations', { params: { page: 1, limit: 20 } })
    setConversations(data.conversations || [])
  }, [])

  const openConversation = async (conversationId) => {
    setLoadingConversation(true)
    setError('')
    try {
      const { data } = await api.get(`/student/jarvis/conversations/${encodeURIComponent(conversationId)}`)
      setActiveConversation(data.conversation)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Could not open this conversation.')
    } finally {
      setLoadingConversation(false)
    }
  }

  const handleSend = async (text, options = {}) => {
    const messageText = String(text || '').trim()
    if (!messageText || sending) return null
    setSending(true)
    setError('')
    setNotice('')
    if (text === draft) setDraft('')

    const requestLanguage = options.language || language

    try {
      const { data } = await api.post('/student/jarvis/chat', {
        message: messageText,
        ...(activeConversation?._id ? { conversationId: activeConversation._id } : {}),
        language: requestLanguage,
      })
      setActiveConversation(data.conversation)
      setSummary((prev) => ({
        ...(prev || {}),
        aiHealth: {
          ...(prev?.aiHealth || {}),
          available: Boolean(data.aiAvailable),
          status: data.aiAvailable ? 'online' : 'offline',
          reason: data.aiReason || null,
        },
        todayPlan: data.studySnapshot?.todayPlan ?? prev?.todayPlan ?? null,
        backlog: data.studySnapshot?.backlog ?? prev?.backlog ?? null,
        progressOverview: data.studySnapshot?.progressOverview ?? prev?.progressOverview ?? null,
      }))
      await refreshConversations()
      return data
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'PROTTOY AI could not process your request.')
      return null
    } finally {
      setSending(false)
    }
  }

  const handleDeleteConversation = async (conversationId) => {
    setError('')
    try {
      await api.delete(`/student/jarvis/conversations/${encodeURIComponent(conversationId)}`)
      if (String(activeConversation?._id) === String(conversationId)) {
        setActiveConversation(null)
      }
      setNotice('Conversation removed.')
      await refreshConversations()
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Could not remove conversation.')
    }
  }

  const runSnapshotAction = async (fn, successMessage) => {
    setBusyAction(true)
    setError('')
    setNotice('')
    try {
      await fn()
      await refreshSummary()
      if (successMessage) setNotice(successMessage)
    } catch (requestError) {
      setError(requestError.response?.data?.message || 'Action could not be completed.')
    } finally {
      setBusyAction(false)
    }
  }

  return (
    <StudentLayout
      title="PROTTOY AI"
      description="Ask what to study next, speak in English or Bangla, generate realistic schedules, and manage your academic backlog."
    >
      {error && (
        <div className="student-alert error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={loadWorkspace}>Retry</button>
        </div>
      )}
      {notice && <div className="student-alert success" role="status">{notice}</div>}

      {loading ? (
        <div className="student-state" role="status">Loading PROTTOY AI workspace...</div>
      ) : (
        <div className="jarvis-shell">
          <JarvisStatusIndicator aiHealth={summary?.aiHealth} />

          <div className="jarvis-workspace">
            <aside className="jarvis-card jarvis-history-card" aria-label="Conversation history">
              <header className="jarvis-card-head">
                <h3>Conversations</h3>
                <span style={{ color: 'var(--student-muted)', fontSize: 10 }}>{conversations.length}</span>
              </header>
              <div className="jarvis-history-list">
                {conversations.length === 0 ? (
                  <small style={{ color: 'var(--student-muted)', padding: 6 }}>
                    Your PROTTOY AI conversations will appear here.
                  </small>
                ) : (
                  conversations.map((item) => {
                    const isActive = String(activeConversation?._id) === String(item._id)
                    return (
                      <div key={item._id} className={`jarvis-history-item ${isActive ? 'active' : ''}`}>
                        <button
                          type="button"
                          className="jarvis-history-select"
                          onClick={() => openConversation(item._id)}
                        >
                          <strong><FiMessageSquare style={{ verticalAlign: 'middle', marginRight: 5 }} />{item.title}</strong>
                          <small>{item.lastMessagePreview || item.conversationType}</small>
                        </button>
                        <button
                          type="button"
                          className="jarvis-icon-btn"
                          aria-label={`Delete ${item.title}`}
                          onClick={() => handleDeleteConversation(item._id)}
                        >
                          <FiTrash2 />
                        </button>
                      </div>
                    )
                  })
                )}
              </div>
            </aside>

            <JarvisChatWindow
              conversation={activeConversation}
              draft={draft}
              onDraftChange={setDraft}
              onSend={handleSend}
              onNewChat={() => setActiveConversation(null)}
              onDeleteConversation={handleDeleteConversation}
              sending={sending}
              loadingConversation={loadingConversation}
              language={language}
              onLanguageChange={setLanguage}
            />

            <JarvisStudySnapshot
              summary={summary}
              busyAction={busyAction}
              onGeneratePlan={() => runSnapshotAction(
                () => api.post('/student/study-plans/generate', { planType: 'daily' }),
                'Daily study plan updated.',
              )}
              onTogglePlannedTask={(planId, taskKey, status) => runSnapshotAction(
                () => api.patch(`/student/study-plans/${encodeURIComponent(planId)}/tasks/${encodeURIComponent(taskKey)}`, { status }),
                status === 'completed' ? 'Task marked completed.' : 'Task reopened.',
              )}
              onStartSession={(recommended) => runSnapshotAction(
                () => api.post('/student/study-sessions/start', {
                  ...(recommended?.listingId ? { listingId: recommended.listingId } : {}),
                  ...(recommended?.lessonId ? { lessonId: recommended.lessonId } : {}),
                  ...(recommended?.sourceTaskId ? { taskId: recommended.sourceTaskId } : {}),
                  ...(recommended?.estimatedMinutes ? { plannedMinutes: recommended.estimatedMinutes } : {}),
                }),
                'Study session started.',
              )}
              onPauseSession={(sessionId) => runSnapshotAction(
                () => api.patch(`/student/study-sessions/${encodeURIComponent(sessionId)}/pause`),
              )}
              onResumeSession={(sessionId) => runSnapshotAction(
                () => api.patch(`/student/study-sessions/${encodeURIComponent(sessionId)}/resume`),
              )}
              onCompleteSession={(sessionId) => runSnapshotAction(
                () => api.patch(`/student/study-sessions/${encodeURIComponent(sessionId)}/complete`, {}),
                'Study session completed and logged.',
              )}
              onCancelSession={(sessionId) => runSnapshotAction(
                () => api.patch(`/student/study-sessions/${encodeURIComponent(sessionId)}/cancel`, {}),
                'Study session cancelled.',
              )}
            />
          </div>

        </div>
      )}
    </StudentLayout>
  )
}