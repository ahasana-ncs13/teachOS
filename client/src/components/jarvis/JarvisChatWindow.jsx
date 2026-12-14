import { useEffect, useRef, useState } from 'react'
import { FiCpu, FiPlus, FiSend, FiTrash2 } from 'react-icons/fi'
import JarvisMessage from './JarvisMessage'
import JarvisSuggestedQuestions from './JarvisSuggestedQuestions'
import { ProttoyMicButton, ProttoyResponsePlayer } from '../prottoy'
import { useSpeechRecognition } from '../../hooks/prottoy/useSpeechRecognition'
import '../../styles/prottoy-voice.css'

const toVoiceLang = (lang) => (String(lang || '').toLowerCase().startsWith('bn') ? 'bn-BD' : 'en-US')
const isAssistant = (msg) => ['assistant', 'ai', 'jarvis', 'prottoy'].includes(String(msg?.role || msg?.sender || '').toLowerCase())

export default function JarvisChatWindow({
  conversation,
  draft,
  onDraftChange,
  onSend,
  onNewChat,
  onDeleteConversation,
  sending,
  loadingConversation,
  language,
  onLanguageChange,
}) {
  const scrollRef = useRef(null)
  const draftRef = useRef(draft)
  const usedVoiceRef = useRef(false)
  const [autoPlayKey, setAutoPlayKey] = useState('')

  const voiceLang = toVoiceLang(language)
  const messages = conversation?.messages || []

  useEffect(() => {
    draftRef.current = draft
  }, [draft])

  const { isSupported: micSupported, isListening, interimTranscript, error: micError, start, stop, clearError } =
    useSpeechRecognition({
      lang: voiceLang,
      onFinalTranscript: (spoken) => {
        usedVoiceRef.current = true
        const current = draftRef.current.trim()
        onDraftChange(current ? `${current} ${spoken}` : spoken)
      },
    })

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [messages.length, sending, interimTranscript])

  let lastAssistantIndex = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (isAssistant(messages[i])) { lastAssistantIndex = i; break }
  }

  const submitMessage = async (text) => {
    const trimmed = String(text || '').trim()
    if (!trimmed || sending) return
    if (isListening) stop()
    clearError()
    const fromVoice = usedVoiceRef.current
    usedVoiceRef.current = false
    setAutoPlayKey('')
    const result = await onSend(trimmed, { source: fromVoice ? 'voice' : 'text', language: voiceLang })
    if (fromVoice && result?.conversation?.messages?.length) {
      const nextMsgs = result.conversation.messages
      const idx = nextMsgs.length - 1
      setAutoPlayKey(`${nextMsgs[idx].createdAt || idx}-${idx}`)
    }
  }

  const handleSubmit = (event) => {
    event.preventDefault()
    submitMessage(draft)
  }

  const handleKeyDown = (event) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submitMessage(draft)
    }
  }

  const handleDraftEdit = (event) => {
    if (!event.target.value.trim()) usedVoiceRef.current = false
    onDraftChange(event.target.value)
  }

  const toggleMic = () => {
    if (isListening) stop()
    else {
      clearError()
      start()
    }
  }

  const resetVoice = () => {
    if (isListening) stop()
    usedVoiceRef.current = false
    setAutoPlayKey('')
  }

  return (
    <section className="jarvis-card jarvis-chat-card" aria-label="PROTTOY AI conversation">
      <header className="jarvis-card-head">
        <div style={{ minWidth: 0 }}>
          <h2>{conversation?.title || 'New PROTTOY AI Study Chat'}</h2>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          <select
            aria-label="Assistant language"
            value={voiceLang}
            onChange={(event) => {
              resetVoice()
              onLanguageChange(event.target.value)
            }}
            disabled={sending}
            className="jarvis-btn"
            style={{ minHeight: 30, padding: '0 8px' }}
          >
            <option value="en-US">English</option>
            <option value="bn-BD">বাংলা (Bangla)</option>
          </select>
          <button
            type="button"
            className="jarvis-btn"
            onClick={() => {
              resetVoice()
              onNewChat()
            }}
            disabled={sending}
          >
            <FiPlus /> New Chat
          </button>
          {conversation?._id && (
            <button
              type="button"
              className="jarvis-icon-btn"
              aria-label="Delete current conversation"
              title="Delete conversation"
              disabled={sending}
              onClick={() => {
                resetVoice()
                onDeleteConversation(conversation._id)
              }}
            >
              <FiTrash2 />
            </button>
          )}
        </div>
      </header>

      <JarvisSuggestedQuestions onSelect={submitMessage} disabled={sending || loadingConversation} />

      <div ref={scrollRef} className="jarvis-messages" role="log" aria-live="polite">
        {loadingConversation ? (
          <div className="student-state">Loading conversation...</div>
        ) : messages.length === 0 ? (
          <div className="jarvis-empty-chat">
            <FiCpu />
            <h3>Ask PROTTOY AI what to study next</h3>
            <p>
              PROTTOY AI reads your enrolled courses, incomplete lessons, upcoming deadlines, backlog, and logged study
              hours to give practical guidance, by text or voice, even when local AI is offline.
            </p>
          </div>
        ) : (
          messages.map((msg, index) => {
            const msgKey = `${msg.createdAt || index}-${index}`
            const showPlayer = index === lastAssistantIndex && !sending
            return (
              <div key={msgKey} style={{ display: 'contents' }}>
                <JarvisMessage message={msg} messageKey={msgKey} speechSupported={false} />
                {showPlayer && (
                  <ProttoyResponsePlayer
                    key={msgKey}
                    text={msg.content ?? msg.text ?? ''}
                    autoPlay={autoPlayKey === msgKey}
                  />
                )}
              </div>
            )
          })
        )}

        {sending && (
          <div className="jarvis-msg assistant">
            <div className="jarvis-msg-bubble">PROTTOY AI is checking your TeachOS study plan and progress...</div>
          </div>
        )}
      </div>

      {(isListening || micError || !micSupported) && (
        <div
          className={`jarvis-voice-status ${isListening ? 'is-listening' : 'is-warning'}`}
          role="status"
          aria-live="polite"
          style={{ margin: '0 14px 8px' }}
        >
          {isListening
            ? (interimTranscript ? `Listening: ${interimTranscript}` : `Listening (${voiceLang === 'bn-BD' ? 'Bangla' : 'English'})... tap the mic again to stop.`)
            : micError || 'Voice input is not supported in this browser. You can still type your question.'}
        </div>
      )}

      <form className="jarvis-composer" onSubmit={handleSubmit}>
        <ProttoyMicButton
          isListening={isListening}
          isSupported={micSupported}
          disabled={sending || loadingConversation}
          onToggle={toggleMic}
        />
        <textarea
          aria-label="Ask PROTTOY AI a study question"
          placeholder="Ask about today's plan, backlog, weak topics, or tap the mic and speak..."
          value={draft}
          onChange={handleDraftEdit}
          onKeyDown={handleKeyDown}
          disabled={sending}
          rows={1}
        />
        <button type="submit" className="jarvis-btn primary" disabled={sending || !draft.trim()}>
          <FiSend /> {sending ? 'Sending...' : 'Send'}
        </button>
      </form>
    </section>
  )
}