import { useCallback, useEffect, useRef, useState } from 'react';

// `null` means "expected, don't show an error" (e.g. we aborted on purpose).
const ERROR_MESSAGES = {
  'not-allowed': 'Microphone access was denied. Allow the mic in your browser settings, or type your question.',
  'service-not-allowed': 'Voice input is blocked in this browser. Please type your question.',
  'no-speech': 'No speech was detected. Try again and speak a little closer to the mic.',
  'audio-capture': 'No microphone was found. Check your device, or type your question.',
  network: 'Voice input needs an internet connection. Please type your question.',
  'language-not-supported': 'Voice input does not support this language here. Switch language or type instead.',
  aborted: null,
};

const FALLBACK_ERROR = 'Voice input stopped unexpectedly. You can keep typing instead.';

function getRecognitionConstructor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

/**
 * Speech-to-text through the browser's Web Speech API.
 * Only text is ever surfaced; no MediaRecorder or audio buffers are created,
 * so PROTTOY AI never holds, uploads, or stores raw audio.
 */
export function useSpeechRecognition({ lang = 'en-US', onFinalTranscript } = {}) {
  const [isSupported] = useState(() => Boolean(getRecognitionConstructor()));
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [error, setError] = useState(null);

  const recognitionRef = useRef(null);
  const onFinalRef = useRef(onFinalTranscript);

  useEffect(() => {
    onFinalRef.current = onFinalTranscript;
  });

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const start = useCallback(() => {
    const Recognition = getRecognitionConstructor();
    if (!Recognition) {
      setError('Voice input is not supported in this browser. Please type your question.');
      return;
    }

    recognitionRef.current?.abort();

    const recognition = new Recognition();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setError(null);
      setIsListening(true);
    };

    recognition.onresult = (event) => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else interim += result[0].transcript;
      }
      setInterimTranscript(interim);
      const trimmed = finalText.trim();
      if (trimmed) onFinalRef.current?.(trimmed);
    };

    recognition.onerror = (event) => {
      const message = ERROR_MESSAGES[event.error];
      if (message === null) return;
      setError(message ?? FALLBACK_ERROR);
    };

    recognition.onend = () => {
      setIsListening(false);
      setInterimTranscript('');
      if (recognitionRef.current === recognition) recognitionRef.current = null;
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setError(FALLBACK_ERROR);
    }
  }, [lang]);

  useEffect(() => {
    recognitionRef.current?.abort();
  }, [lang]);

  useEffect(() => () => recognitionRef.current?.abort(), []);

  const clearError = useCallback(() => setError(null), []);

  return { isSupported, isListening, interimTranscript, error, start, stop, clearError };
}
