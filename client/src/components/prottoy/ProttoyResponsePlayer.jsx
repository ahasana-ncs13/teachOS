import { useEffect, useId } from 'react';
import { FiPause, FiPlay, FiSquare } from 'react-icons/fi';
import { MAX_RATE, MIN_RATE, useSpeechSynthesis } from '../../hooks/prottoy/useSpeechSynthesis.js';
import { detectLang } from '../../hooks/prottoy/speechText.js';
import '../../styles/prottoy-voice.css';

export default function ProttoyResponsePlayer({ text, lang, autoPlay = false }) {
  const rateId = useId();
  const { isSupported, status, rate, voiceInfo, hasBanglaVoice, error, speak, pause, resume, stop, setRate } =
    useSpeechSynthesis();

  const resolvedLang = lang ?? detectLang(text ?? '');
  const isBangla = resolvedLang.startsWith('bn');
  const hasText = Boolean(text?.trim());

  useEffect(() => {
    if (autoPlay && hasText) speak(text, resolvedLang);
    return stop;
  }, [text, resolvedLang, autoPlay, hasText, speak, stop]);

  if (!isSupported) {
    return (
      <p className="prottoy-player__note">
        Read-aloud isn&apos;t available in this browser. The reply is still shown as text.
      </p>
    );
  }

  const handlePlay = () => {
    if (status === 'paused') resume();
    else speak(text, resolvedLang);
  };

  const statusLabel = { idle: 'Ready', speaking: 'Speaking', paused: 'Paused' }[status];

  return (
    <section className="prottoy-player" aria-label="Read reply aloud">
      <div className="prottoy-player__controls">
        {status === 'speaking' ? (
          <button type="button" className="prottoy-player__btn is-primary" onClick={pause}>
            <FiPause aria-hidden="true" />
            <span>Pause</span>
          </button>
        ) : (
          <button
            type="button"
            className="prottoy-player__btn is-primary"
            onClick={handlePlay}
            disabled={!hasText}
          >
            <FiPlay aria-hidden="true" />
            <span>{status === 'paused' ? 'Resume' : 'Listen'}</span>
          </button>
        )}
        <button
          type="button"
          className="prottoy-player__btn"
          onClick={stop}
          disabled={status === 'idle'}
        >
          <FiSquare aria-hidden="true" />
          <span>Stop</span>
        </button>

        <div className="prottoy-player__rate">
          <label htmlFor={rateId}>Speed</label>
          <input
            id={rateId}
            type="range"
            min={MIN_RATE}
            max={MAX_RATE}
            step={0.25}
            value={rate}
            onChange={(event) => setRate(event.target.value)}
            aria-valuetext={`${rate} times`}
          />
          <output htmlFor={rateId}>{rate.toFixed(2)}×</output>
        </div>

        <span className={`prottoy-player__status is-${status}`} aria-live="polite">
          {statusLabel}
        </span>
      </div>

      {isBangla && (voiceInfo?.isFallback || !hasBanglaVoice) && (
        <p className="prottoy-player__note">
          No Bangla voice is installed, so your browser&apos;s default voice may mispronounce this reply. Add one in
          your device&apos;s speech settings (Windows: Settings → Time &amp; language → Speech; Android: Google
          Text-to-speech → Bengali).
        </p>
      )}
      {error && (
        <p className="prottoy-player__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
