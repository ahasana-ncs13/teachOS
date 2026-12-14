const DEFAULT_PROMPTS = [
  'What should I study today?',
  'Show my backlog',
  'Create a two-hour study plan',
  "I missed yesterday's plan",
  'Explain my progress',
  'Which topic is my weakest?',
]

export default function JarvisSuggestedQuestions({ onSelect, disabled }) {
  return (
    <div className="jarvis-suggestions" aria-label="Suggested questions">
      {DEFAULT_PROMPTS.map((prompt) => (
        <button
          key={prompt}
          type="button"
          className="jarvis-chip"
          disabled={disabled}
          onClick={() => onSelect(prompt)}
        >
          {prompt}
        </button>
      ))}
    </div>
  )
}
