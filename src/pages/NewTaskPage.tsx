import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError } from '../api/client'
import { EmptyState, Notice } from '../components/StateViews'
import { hasErrors, validateTaskInput, type TaskErrors } from '../lib/validation'
import { agentProvider } from '../providers/AgentProvider'
import { executionProvider } from '../providers/githubActions'
import { useTaskStore } from '../store/TaskStore'

export default function NewTaskPage() {
  const { projects, createTask } = useTaskStore()
  const navigate = useNavigate()
  const [projectId, setProjectId] = useState(() =>
    projects.length === 1 ? projects[0].id : '',
  )
  const [prompt, setPrompt] = useState('')
  const [errors, setErrors] = useState<TaskErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const providerConfigured = executionProvider.isConfigured()
  const agentConfigured = agentProvider.isConfigured()

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)

    const nextErrors = validateTaskInput({ projectId, prompt }, projects)
    setErrors(nextErrors)
    if (hasErrors(nextErrors)) return

    setSubmitting(true)
    try {
      const task = await createTask({ projectId, prompt })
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

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">New task</p>
          <h1>Create a task</h1>
          <p className="page-lede">
            Describe the change you want. The task will run on a new branch and prepare a pull
            request for your review — never directly on the default branch.
          </p>
        </div>
      </header>

      {projects.length === 0 ? (
        <EmptyState
          title="Register a project first"
          description="Tasks can only target projects you explicitly register. Add a GitHub repository, then come back to create a task."
          action={
            <Link className="button primary" to="/projects">
              Register a project
            </Link>
          }
        />
      ) : (
        <>
          {!providerConfigured || !agentConfigured ? (
            <Notice tone="warning" title="This task will be queued, not started">
              {!agentConfigured ? (
                <p>
                  <strong>No agent provider connected.</strong>
                </p>
              ) : null}
              <p>
                {!providerConfigured
                  ? 'Remote execution is not connected.'
                  : 'The execution provider cannot start tasks without a configured agent.'}{' '}
                The task is saved to your private server and stays <strong>Queued</strong> until the
                missing providers are configured.
              </p>
            </Notice>
          ) : null}

          <form className="card form" onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label htmlFor="task-project">Project</label>
              <select
                id="task-project"
                value={projectId}
                onChange={(event) => {
                  setProjectId(event.target.value)
                  setErrors((current) => ({ ...current, projectId: undefined }))
                }}
                aria-invalid={Boolean(errors.projectId)}
                aria-describedby={errors.projectId ? 'task-project-error' : 'task-project-hint'}
                required
              >
                <option value="">Select a project…</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name} ({project.defaultBranch})
                  </option>
                ))}
              </select>
              <p id="task-project-hint" className="hint">
                Only projects registered in this hub are available.
              </p>
              {errors.projectId ? (
                <p id="task-project-error" className="field-error">
                  {errors.projectId}
                </p>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor="task-prompt">Task prompt</label>
              <textarea
                id="task-prompt"
                value={prompt}
                onChange={(event) => {
                  setPrompt(event.target.value)
                  setErrors((current) => ({ ...current, prompt: undefined }))
                }}
                rows={8}
                maxLength={4000}
                placeholder="Example: Add keyboard shortcuts to the note editor and cover them with tests."
                aria-invalid={Boolean(errors.prompt)}
                aria-describedby={errors.prompt ? 'task-prompt-error' : 'task-prompt-hint'}
                required
              />
              <div className="field-footer">
                <p id="task-prompt-hint" className="hint">
                  Be specific about the change and how to verify it.
                </p>
                <span className="hint" aria-live="polite">
                  {prompt.length} / 4,000
                </span>
              </div>
              {errors.prompt ? (
                <p id="task-prompt-error" className="field-error">
                  {errors.prompt}
                </p>
              ) : null}
            </div>

            {formError ? (
              <Notice tone="danger" title="Task not created">
                <p>{formError}</p>
              </Notice>
            ) : null}

            <div className="form-actions">
              <button type="submit" className="button primary" disabled={submitting}>
                {submitting ? 'Queuing…' : 'Queue task'}
              </button>
              <Link className="button ghost" to="/">
                Cancel
              </Link>
            </div>

            <p className="hint">
              Task prompts are treated as untrusted input. A task can only target the project you
              select here, and no credentials are stored in the browser.
            </p>
          </form>
        </>
      )}
    </div>
  )
}
