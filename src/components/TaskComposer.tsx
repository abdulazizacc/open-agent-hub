import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError } from '../api/client'
import { hasErrors, validateTaskInput, type TaskErrors } from '../lib/validation'
import { useGitHubActionsConfigured } from '../providers/githubActions'
import { useComposerAssist } from '../hooks/useComposerAssist'
import { useTaskStore } from '../store/TaskStore'
import { ComposerAssist } from './ComposerAssist'
import { Notice } from './StateViews'
import { SendIcon } from './Icons'

type ComposerVariant = 'home' | 'page' | 'docked'

interface TaskComposerProps {
  variant?: ComposerVariant
  defaultProjectId?: string
  placeholder?: string
  autoFocus?: boolean
  hideProviderHint?: boolean
}

export function TaskComposer({
  variant = 'home',
  defaultProjectId,
  placeholder = 'Describe the change you want the agent to make…',
  autoFocus = false,
  hideProviderHint = false,
}: TaskComposerProps) {
  const { projects, createTask } = useTaskStore()
  const navigate = useNavigate()
  const providerConfigured = useGitHubActionsConfigured()
  const promptId = useId()
  const projectIdField = useId()
  const hintId = useId()
  const errorId = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const [projectId, setProjectId] = useState(() => {
    if (defaultProjectId && projects.some((project) => project.id === defaultProjectId)) {
      return defaultProjectId
    }
    return projects.length === 1 ? projects[0].id : ''
  })
  const [prompt, setPrompt] = useState('')
  const [errors, setErrors] = useState<TaskErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const assist = useComposerAssist({ value: prompt, setValue: setPrompt })

  useEffect(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 240)}px`
  }, [prompt])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)
    if (assist.busy) return

    const nextErrors = validateTaskInput({ projectId, prompt }, projects)
    setErrors(nextErrors)
    if (hasErrors(nextErrors)) return

    setSubmitting(true)
    try {
      const task = await createTask({ projectId, prompt })
      setPrompt('')
      assist.reset()
      navigate(`/tasks/${task.id}`)
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.fields) {
          setErrors({
            projectId: error.fields.projectId,
            prompt: error.fields.prompt,
          })
        }
        setFormError(error.message)
      } else {
        setFormError(error instanceof Error ? error.message : 'The task could not be created.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (!submitting && !assist.busy) formRef.current?.requestSubmit()
  }

  const describedBy = [
    errors.prompt ? errorId : null,
    `${hintId}-guidance`,
    `${hintId}-project`,
    errors.projectId ? `${errorId}-project` : null,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <form
      ref={formRef}
      className={`composer composer-${variant}`}
      onSubmit={handleSubmit}
      noValidate
    >
      <div className="composer-field">
        <label htmlFor={promptId} className="composer-label">
          Task prompt
        </label>
        <textarea
          ref={textareaRef}
          id={promptId}
          value={prompt}
          onChange={(event) => {
            setPrompt(event.target.value)
            setErrors((current) => ({ ...current, prompt: undefined }))
          }}
          onKeyDown={handleKeyDown}
          rows={variant === 'home' ? 3 : 2}
          maxLength={4000}
          placeholder={placeholder}
          autoFocus={autoFocus}
          aria-invalid={Boolean(errors.prompt)}
          aria-describedby={describedBy}
          required
        />
      </div>

      <ComposerAssist state={assist} />

      {!hideProviderHint && !providerConfigured ? (
        <p className="composer-provider-hint">
          Remote execution is not connected yet. New tasks are saved as{' '}
          <strong>Queued</strong> on your private server.
        </p>
      ) : null}

      <div className="composer-bar">
        <div className="composer-project">
          <label htmlFor={projectIdField} className="composer-label">
            Project
          </label>
          <select
            id={projectIdField}
            value={projectId}
            onChange={(event) => {
              setProjectId(event.target.value)
              setErrors((current) => ({ ...current, projectId: undefined }))
            }}
            aria-invalid={Boolean(errors.projectId)}
            aria-describedby={
              errors.projectId ? `${errorId}-project` : `${hintId}-project`
            }
            required
          >
            <option value="">Select a project…</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name} ({project.defaultBranch})
              </option>
            ))}
          </select>
        </div>

        <div className="composer-actions">
          <span className="composer-count" aria-live="polite">
            {prompt.length} / 4,000
          </span>
          <button
            type="submit"
            className="button primary composer-submit"
            disabled={submitting || projects.length === 0 || assist.busy}
          >
            <span>{submitting ? 'Sending…' : variant === 'docked' ? 'Start task' : 'Queue task'}</span>
            <SendIcon width={17} height={17} />
          </button>
        </div>
      </div>

      <div className="composer-guidance">
        <p id={`${hintId}-guidance`} className="hint">
          Be specific about the change and how to verify it. Enter to send, Shift+Enter for a new
          line. Runs target a new branch and prepare a pull request for your review.
        </p>
        <p id={`${hintId}-project`} className="hint composer-project-hint">
          Only projects registered in this hub are available. The task prompt is treated as
          untrusted input and no credentials are stored in the browser.
        </p>
      </div>

      {errors.projectId ? (
        <p id={`${errorId}-project`} className="field-error">
          {errors.projectId}
        </p>
      ) : null}

      {errors.prompt ? (
        <p id={errorId} className="field-error">
          {errors.prompt}
        </p>
      ) : null}

      {formError ? (
        <Notice tone="danger" title="Task not created">
          <p>{formError}</p>
        </Notice>
      ) : null}
    </form>
  )
}
