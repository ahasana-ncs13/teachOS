function formatTime(value) {
  if (!value) return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function getModeLabel(mode) {
  if (mode === 'offline_fallback') return 'Deterministic Fallback'
  if (mode === 'ollama') return 'PROTTOY AI'
  return null
}

export default function JarvisMessage({ message, messageKey }) {
  const isUser = message.role === 'user'
  const mode = message.metadata?.mode
  const modeLabel = getModeLabel(mode)
  const time = formatTime(message.createdAt)

  return (
    <article
      className={`jarvis-msg ${isUser ? 'user' : 'assistant'}`}
      data-message-key={messageKey}
      aria-label={isUser ? 'Your message' : 'PROTTOY AI reply'}
    >
      <div className="jarvis-msg-bubble">{message.content}</div>
      <div className="jarvis-msg-meta">
        {!isUser && modeLabel && (
          <span className={`jarvis-mode-tag ${mode === 'offline_fallback' ? 'fallback' : ''}`}>
            {modeLabel}
          </span>
        )}
        {time && <time dateTime={message.createdAt}>{time}</time>}
      </div>
    </article>
  )
}