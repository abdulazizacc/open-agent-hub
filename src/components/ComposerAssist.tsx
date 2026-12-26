import { useId } from 'react'
import type { ComposerAssistState } from '../hooks/useComposerAssist'
import {
  MAX_COMPOSER_CHARS,
  MAX_RECORDING_SECONDS,
  formatRecordingTime,
} from '../lib/composerAssist'
import { MicIcon, SparklesIcon } from './Icons'

interface ComposerAssistProps {
  state: ComposerAssistState
}

export function ComposerAssist({ state }: ComposerAssistProps) {
  const suggestionId = useId()
  const {
    improving,
    recordingPhase,
    recordingSeconds,
    error,
    suggestion,
    busy,
    canImprove,
    improve,
    toggleRecording,
    updateSuggestion,
    applySuggestion,
    discardSuggestion,
    clearError,
  } = state

  const progressText = improving
    ? 'Asking Groq to enhance your prompt…'
    : recordingPhase === 'requesting'
      ? 'Waiting for microphone permission…'
      : recordingPhase === 'recording'
        ? `Recording… ${formatRecordingTime(recordingSeconds)} / ${formatRecordingTime(MAX_RECORDING_SECONDS)}`
        : recordingPhase === 'transcribing'
          ? 'Transcribing your recording…'
          : ''

  const recordLabel =
    recordingPhase === 'requesting'
      ? 'Starting microphone…'
      : recordingPhase === 'recording'
        ? `Stop recording (${formatRecordingTime(recordingSeconds)})`
        : recordingPhase === 'transcribing'
          ? 'Transcribing…'
          : 'Record voice'

  const recordDisabled =
    improving || recordingPhase === 'requesting' || recordingPhase === 'transcribing'

  return (
    <div className="composer-assist">
      <div className="composer-assist-actions">
        <button
          type="button"
          className="button secondary composer-assist-button"
          onClick={() => void improve()}
          disabled={!canImprove}
          aria-busy={improving}
        >
          <SparklesIcon width={16} height={16} />
          <span>{improving ? 'Enhancing…' : 'Enhance prompt'}</span>
        </button>
        <button
          type="button"
          className={`button secondary composer-assist-button${
            recordingPhase === 'recording' ? ' is-recording' : ''
          }`}
          onClick={() => void toggleRecording()}
          disabled={recordDisabled}
          aria-pressed={recordingPhase === 'recording'}
        >
          <MicIcon width={16} height={16} />
          <span>{recordLabel}</span>
        </button>
        {busy ? (
          <span className="composer-assist-status" role="status">
            {progressText}
          </span>
        ) : null}
      </div>

      {suggestion !== null ? (
        <div
          className="composer-assist-suggestion"
          role="region"
          aria-label="Suggested prompt"
        >
          <label htmlFor={suggestionId} className="composer-label">
            Suggested prompt
          </label>
          <textarea
            id={suggestionId}
            value={suggestion}
            onChange={(event) => updateSuggestion(event.target.value)}
            rows={3}
            maxLength={MAX_COMPOSER_CHARS}
            aria-describedby={`${suggestionId}-hint`}
          />
          <div className="composer-assist-suggestion-actions">
            <p id={`${suggestionId}-hint`} className="hint">
              Groq may rewrite the wording and structure while keeping your details. Edit the
              suggestion before using it; your original draft stays in place until you accept.
            </p>
            <div className="form-actions">
              <button
                type="button"
                className="button primary"
                onClick={applySuggestion}
                disabled={!suggestion.trim()}
              >
                Use suggestion
              </button>
              <button
                type="button"
                className="button ghost"
                onClick={discardSuggestion}
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="composer-assist-error" role="alert">
          <div>
            <p>{error}</p>
            <p className="hint">Your draft was not changed.</p>
          </div>
          <button
            type="button"
            className="button ghost composer-assist-dismiss"
            onClick={clearError}
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </div>
  )
}
