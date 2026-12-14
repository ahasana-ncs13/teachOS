import { useCallback, useEffect, useRef, useState } from 'react';
import { pickVoice, splitIntoChunks } from './speechText.js';

function getSynth() {
  if (typeof window === 'undefined') return null;
  if (!('speechSynthesis' in window) || !window.SpeechSynthesisUtterance) return null;
  return window.speechSynthesis;
}

export const MIN_RATE = 0.5;
export const MAX_RATE = 2;

/**
 * Text-to-speech through the browser. Speech is generated on the device
 * and played directly; no audio file is created or stored.
 */
export function useSpeechSynthesis() {
  const [synth] = useState(getSynth);
  const [voices, setVoices] = useState(() => synth?.getVoices() ?? []);
  const [status, setStatus] = useState('idle');
  const [rate, setRateState] = useState(1);
  const [voiceInfo, setVoiceInfo] = useState(null);
  const [error, setError] = useState(null);

  const sessionRef = useRef(0);
  const chunksRef = useRef([]);
  const indexRef = useRef(0);
  const langRef = useRef('en-US');
  const rateRef = useRef(1);
  const voicesRef = useRef(voices);
  voicesRef.current = voices;

  useEffect(() => {
    if (!synth) return undefined;
    const updateVoices = () => setVoices(synth.getVoices());
    updateVoices();
    synth.addEventListener('voiceschanged', updateVoices);
    return () => {
      synth.removeEventListener('voiceschanged', updateVoices);
      sessionRef.current += 1;
      synth.cancel();
    };
  }, [synth]);

  const queueFrom = useCallback(
    (startIndex) => {
      if (!synth) return;
      synth.cancel();
      const session = (sessionRef.current += 1);
      const chunks = chunksRef.current;
      const { voice, isFallback } = pickVoice(voicesRef.current, langRef.current);
      setVoiceInfo({ name: voice?.name ?? null, lang: langRef.current, isFallback });

      for (let index = startIndex; index < chunks.length; index += 1) {
        const utterance = new SpeechSynthesisUtterance(chunks[index]);
        utterance.lang = voice?.lang ?? langRef.current;
        if (voice) utterance.voice = voice;
        utterance.rate = rateRef.current;

        utterance.onstart = () => {
          if (session !== sessionRef.current) return;
          indexRef.current = index;
          setStatus((current) => (current === 'paused' ? current : 'speaking'));
        };
        utterance.onend = () => {
          if (session !== sessionRef.current || index !== chunks.length - 1) return;
          indexRef.current = 0;
          setStatus('idle');
        };
        utterance.onerror = (event) => {
          if (session !== sessionRef.current) return;
          if (event.error === 'interrupted' || event.error === 'canceled') return;
          setStatus('idle');
          setError('Your browser could not read this reply aloud. The text is still shown above.');
        };
        synth.speak(utterance);
      }
      setStatus('speaking');
    },
    [synth],
  );

  const speak = useCallback(
    (text, lang = 'en-US') => {
      if (!synth) return;
      const chunks = splitIntoChunks(text ?? '');
      if (chunks.length === 0) return;
      setError(null);
      chunksRef.current = chunks;
      langRef.current = lang;
      indexRef.current = 0;
      queueFrom(0);
    },
    [synth, queueFrom],
  );

  const pause = useCallback(() => {
    if (!synth || !synth.speaking) return;
    synth.pause();
    setStatus('paused');
  }, [synth]);

  const resume = useCallback(() => {
    if (!synth) return;
    // Android Chrome treats pause() as cancel(), so re-queue the current chunk.
    if (synth.speaking && synth.paused) {
      synth.resume();
      setStatus('speaking');
    } else {
      queueFrom(indexRef.current);
    }
  }, [synth, queueFrom]);

  const stop = useCallback(() => {
    if (!synth) return;
    sessionRef.current += 1;
    synth.cancel();
    indexRef.current = 0;
    setStatus('idle');
  }, [synth]);

  const setRate = useCallback(
    (nextRate) => {
      const clamped = Math.min(MAX_RATE, Math.max(MIN_RATE, Number(nextRate) || 1));
      rateRef.current = clamped;
      setRateState(clamped);
      // Queued utterances keep their original rate, so restart from the current chunk.
      if (synth?.speaking && !synth.paused) queueFrom(indexRef.current);
    },
    [synth, queueFrom],
  );

  const hasBanglaVoice = voices.some((voice) => voice.lang.toLowerCase().startsWith('bn'));

  return {
    isSupported: Boolean(synth),
    status,
    rate,
    voiceInfo,
    hasBanglaVoice,
    error,
    speak,
    pause,
    resume,
    stop,
    setRate,
  };
}
