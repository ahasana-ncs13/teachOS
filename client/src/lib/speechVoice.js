export function getSpeechRecognitionConstructor() {
  if (typeof window === 'undefined') return null
  return window.SpeechRecognition || window.webkitSpeechRecognition || null
}

export function isSpeechRecognitionSupported() {
  return Boolean(getSpeechRecognitionConstructor())
}

export function isSpeechSynthesisSupported() {
  return typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance === 'function'
}

export function mapSpeechRecognitionError(code) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Enable mic access in your browser settings or type your message below.'
    case 'no-speech':
      return 'No speech was detected. Please try again and speak clearly into your microphone.'
    case 'audio-capture':
      return 'No microphone device was detected. You can type your message below.'
    case 'network':
      return 'Browser speech recognition had a network error. Please try again or type your message.'
    case 'aborted':
      return ''
    default:
      return 'Voice input could not capture speech right now. You can type your message below.'
  }
}

export function pickVoiceForLanguage(voices, language = 'en-US') {
  if (!Array.isArray(voices) || voices.length === 0) return null
  const target = String(language || 'en-US').toLowerCase()
  const prefix = target.split('-')[0]

  const exact = voices.find((voice) => String(voice.lang || '').toLowerCase() === target)
  if (exact) return exact

  const langMatch = voices.find((voice) => String(voice.lang || '').toLowerCase().startsWith(`${prefix}-`) || String(voice.lang || '').toLowerCase() === prefix)
  if (langMatch) return langMatch

  return null
}

export function listVoicesForLanguage(voices, language = 'en-US') {
  if (!Array.isArray(voices)) return []
  const prefix = String(language || 'en-US').toLowerCase().split('-')[0]
  return voices.filter((voice) => String(voice.lang || '').toLowerCase().startsWith(prefix))
}
