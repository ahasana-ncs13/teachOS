import { FiCpu, FiMic, FiMicOff } from 'react-icons/fi'

const hasSpeechRecognition =
  typeof window !== 'undefined' &&
  Boolean(window.SpeechRecognition || window.webkitSpeechRecognition)

const hasSpeechSynthesis =
  typeof window !== 'undefined' && 'speechSynthesis' in window

export default function JarvisStatusIndicator({ aiHealth }) {
  const available = Boolean(aiHealth?.available)
  const label = available
    ? `PROTTOY AI Online (${aiHealth.chatModel || 'Ollama'})`
    : 'PROTTOY AI Offline Fallback Active'
  const title = available
    ? 'PROTTOY AI is connected to your local Ollama model'
    : aiHealth?.reason ||
      'Deterministic planner, backlog, and progress features stay active even when Ollama is offline.'

  const voiceReady = hasSpeechRecognition || hasSpeechSynthesis
  const voiceLabel = hasSpeechRecognition && hasSpeechSynthesis
    ? 'Voice Ready'
    : hasSpeechSynthesis
      ? 'Read-aloud Only'
      : hasSpeechRecognition
        ? 'Voice Input Only'
        : 'Voice Unavailable'
  const voiceTitle = voiceReady
    ? 'Uses your browser speech engine. No audio is recorded or stored.'
    : 'This browser does not support the Web Speech API. Typing still works.'

  return (
    <div className="jarvis-status-bar">
      <div className="jarvis-identity">
        <span className="jarvis-avatar" aria-hidden="true"><FiCpu /></span>
        <div>
          <strong>PROTTOY AI</strong>
          <small>Personal academic companion grounded in your real courses, plans, and study hours.</small>
        </div>
      </div>
      <div className="jarvis-status-pills">
        <span
          className={`jarvis-health-pill ${voiceReady ? 'is-online' : 'is-offline'}`}
          title={voiceTitle}
        >
          {voiceReady ? <FiMic aria-hidden="true" /> : <FiMicOff aria-hidden="true" />}
          {voiceLabel}
        </span>
        <span
          className={`jarvis-health-pill ${available ? 'is-online' : 'is-offline'}`}
          title={title}
          role="status"
          aria-live="polite"
        >
          <span className="jarvis-health-dot" aria-hidden="true" />
          {label}
        </span>
      </div>
    </div>
  )
}