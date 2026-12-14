import { useId, useState } from 'react';
import { FiSend, FiX } from 'react-icons/fi';
import ProttoyMicButton from './ProttoyMicButton.jsx';
import { useSpeechRecognition } from '../../hooks/prottoy/useSpeechRecognition.js';
import { PROTTOY_LANGUAGES } from '../../hooks/prottoy/speechText.js';
import '../../styles/prottoy-voice.css';

const MAX_LENGTH = 2000;

export default function ProttoyVoiceControls({
  onSubmit,
  disabled = false,
  lang: controlledLang,
  onLangChange,
  placeholder = 'Ask PROTTOY AI anything…',
}) {
  const [internalLang, setInternalLang] = useState('en-US');
  const lang = controlledLang ?? internalLang;
  const [transcript, setTranscript] = useState('');
  const [usedVoice, setUsedVoice] = useState(false);
  const fieldId = useId();
  const statusId = useId();

  const { isSupported, isListening, interimTranscript, error, start, stop, clearError } =
    useSpeechRecognition({
      lang,
      onFinalTranscript: (text) => {
        setUsedVoice(true);
        setTranscript((current) => `${current.trimEnd()} ${text}`.trim().slice(0, MAX_LENGTH));
      },
    });

  const changeLang = (nextLang) => {
    if (isListening) stop();
    if (controlledLang === undefined) setInternalLang(nextLang);
    onLangChange?.(nextLang);
  };

  const submit = () => {
    const text = transcript.trim();
    if (!text || disabled) return;
    if (isListening) stop();
    onSubmit?.({ text, lang, source: usedVoice ? 'voice' : 'text' });
    setTranscript('');
    setUsedVoice(false);
    clearError();
  };

  const handleKeyDown = (event) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  let statusText = '';
  if (isListening) statusText = interimTranscript ? `Hearing: ${interimTranscript}` : 'Listening… speak now';

  return (
    <form
      className="prottoy-voice"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="prottoy-voice__toolbar">
        <div className="prottoy-voice__langs" role="radiogroup" aria-label="Voice language">
          {PROTTOY_LANGUAGES.map((option) => (
            <button
              key={option.code}
              type="button"
              role="radio"
              aria-checked={lang === option.code}
              className={`prottoy-chip${lang === option.code ? ' is-active' : ''}`}
              onClick={() => changeLang(option.code)}
            >
              <span lang={option.code}>{option.label}</span>
            </button>
          ))}
        </div>
        <p className="prottoy-voice__privacy">Voice becomes text in your browser. No audio is stored.</p>
      </div>

      <label htmlFor={fieldId} className="prottoy-sr-only">
        Message for PROTTOY AI
      </label>
      <div className={`prottoy-voice__field${isListening ? ' is-listening' : ''}`}>
        <textarea
          id={fieldId}
          value={transcript}
          onChange={(event) => setTranscript(event.target.value.slice(0, MAX_LENGTH))}
          onKeyDown={handleKeyDown}
          placeholder={isListening ? '' : placeholder}
          lang={lang}
          rows={3}
          maxLength={MAX_LENGTH}
          disabled={disabled}
          aria-describedby={statusId}
        />

        <div className="prottoy-voice__actions">
          {transcript && (
            <button
              type="button"
              className="prottoy-icon-btn"
              onClick={() => {
                setTranscript('');
                setUsedVoice(false);
              }}
              aria-label="Clear message"
              title="Clear message"
            >
              <FiX aria-hidden="true" />
            </button>
          )}
          <ProttoyMicButton
            isListening={isListening}
            isSupported={isSupported}
            disabled={disabled}
            onToggle={isListening ? stop : start}
          />
          <button
            type="submit"
            className="prottoy-send"
            disabled={disabled || !transcript.trim()}
            aria-label="Send message"
          >
            <FiSend aria-hidden="true" />
            <span>Send</span>
          </button>
        </div>
      </div>

      <div id={statusId} className="prottoy-voice__status" aria-live="polite">
        {statusText && <p className="prottoy-voice__interim">{statusText}</p>}
        {error && <p className="prottoy-voice__error" role="alert">{error}</p>}
        {!isSupported && (
          <p className="prottoy-voice__note">
            Voice input isn&apos;t available in this browser (try Chrome or Edge). You can type your question instead.
          </p>
        )}
      </div>
    </form>
  );
}
