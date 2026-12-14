import { FiMic, FiMicOff } from 'react-icons/fi';

export default function ProttoyMicButton({ isListening, isSupported, disabled = false, onToggle }) {
  let label = 'Start voice input';
  if (!isSupported) label = 'Voice input is not supported in this browser';
  else if (isListening) label = 'Stop listening';

  return (
    <button
      type="button"
      className={`prottoy-mic${isListening ? ' is-listening' : ''}`}
      onClick={onToggle}
      disabled={disabled || !isSupported}
      aria-pressed={isListening}
      aria-label={label}
      title={label}
    >
      {isListening && <span className="prottoy-mic__pulse" aria-hidden="true" />}
      {isListening ? <FiMicOff aria-hidden="true" /> : <FiMic aria-hidden="true" />}
    </button>
  );
}
