import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../api/client'
import { GitHubProjectsPanel } from '../components/GitHubProjectsPanel'
import { ModelKeyPanel } from '../components/ModelKeyPanel'
import { EmptyState, Notice } from '../components/StateViews'
import { formatDateTime } from '../lib/format'
import {
  hasErrors,
  validateProjectInput,
  type ProjectErrors,
} from '../lib/validation'
import { useTaskStore } from '../store/TaskStore'
import type { NewProjectInput } from '../types'

const EMPTY_FORM: NewProjectInput = {
  name: '',
  repositoryUrl: '',
  defaultBranch: 'main',
  checksCommand: '',
}

export default function ProjectsPage() {
  const { projects, tasks, addProject, removeProject } = useTaskStore()
  const [form, setForm] = useState<NewProjectInput>(EMPTY_FORM)
  const [errors, setErrors] = useState<ProjectErrors>({})
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [removingId, setRemovingId] = useState<string | null>(null)

  function updateField(field: keyof NewProjectInput, value: string) {
    setForm((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setStatusMessage(null)
    setFormError(null)

    const nextErrors = validateProjectInput(form, projects)
    setErrors(nextErrors)
    if (hasErrors(nextErrors)) return

    setSubmitting(true)
    try {
      const project = await addProject(form)
      setStatusMessage(`Registered ${project.name}.`)
      setForm(EMPTY_FORM)
      setErrors({})
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.fields) {
          setErrors({
            name: error.fields.name,
            repositoryUrl: error.fields.repositoryUrl,
            defaultBranch: error.fields.defaultBranch,
            checksCommand: error.fields.checksCommand,
          })
        }
        setFormError(error.message)
      } else {
        setFormError(error instanceof Error ? error.message : 'The project could not be registered.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleRemove(projectId: string) {
    setRemovingId(projectId)
    setRemoveError(null)
    try {
      const result = await removeProject(projectId)
      setConfirmingId(null)
      if (!result.ok) {
        setRemoveError(result.message ?? 'The project could not be removed.')
      }
    } catch (error) {
      setConfirmingId(null)
      setRemoveError(
        error instanceof Error ? error.message : 'The project could not be removed.',
      )
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Projects</p>
          <h1>Your repositories</h1>
          <p className="page-lede">
            Register the repositories tasks are allowed to touch. Nothing outside this list can be
            targeted.
          </p>
        </div>
      </header>

      <GitHubProjectsPanel />
      <ModelKeyPanel />

      <section className="section" aria-labelledby="register-project-heading">
        <h2 id="register-project-heading">Register a project manually</h2>

        <form className="card form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="project-name">Project name</label>
            <input
              id="project-name"
              type="text"
              value={form.name}
              onChange={(event) => updateField('name', event.target.value)}
              placeholder="notes-app"
              autoComplete="off"
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'project-name-error' : undefined}
              required
            />
            {errors.name ? (
              <p id="project-name-error" className="field-error">
                {errors.name}
              </p>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="project-url">GitHub repository URL</label>
            <input
              id="project-url"
              type="url"
              inputMode="url"
              value={form.repositoryUrl}
              onChange={(event) => updateField('repositoryUrl', event.target.value)}
              placeholder="https://github.com/owner/repository"
              autoComplete="off"
              aria-invalid={Boolean(errors.repositoryUrl)}
              aria-describedby={errors.repositoryUrl ? 'project-url-error' : 'project-url-hint'}
              required
            />
            <p id="project-url-hint" className="hint">
              Public or private GitHub repository. You can also connect GitHub above to choose
              repositories without typing these details.
            </p>
            {errors.repositoryUrl ? (
              <p id="project-url-error" className="field-error">
                {errors.repositoryUrl}
              </p>
            ) : null}
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor="project-branch">Default branch</label>
              <input
                id="project-branch"
                type="text"
                value={form.defaultBranch}
                onChange={(event) => updateField('defaultBranch', event.target.value)}
                placeholder="main"
                autoComplete="off"
                aria-invalid={Boolean(errors.defaultBranch)}
                aria-describedby={errors.defaultBranch ? 'project-branch-error' : undefined}
                required
              />
              {errors.defaultBranch ? (
                <p id="project-branch-error" className="field-error">
                  {errors.defaultBranch}
                </p>
              ) : null}
            </div>

            <div className="field">
              <label htmlFor="project-checks">Checks command (optional)</label>
              <input
                id="project-checks"
                type="text"
                value={form.checksCommand}
                onChange={(event) => updateField('checksCommand', event.target.value)}
                placeholder="npm test && npm run lint"
                autoComplete="off"
                aria-invalid={Boolean(errors.checksCommand)}
                aria-describedby={errors.checksCommand ? 'project-checks-error' : 'project-checks-hint'}
              />
              <p id="project-checks-hint" className="hint">
                Run by the remote workflow when possible.
              </p>
              {errors.checksCommand ? (
                <p id="project-checks-error" className="field-error">
                  {errors.checksCommand}
                </p>
              ) : null}
            </div>
          </div>

          {formError ? (
            <Notice tone="danger" title="Project not registered">
              <p>{formError}</p>
            </Notice>
          ) : null}

          {statusMessage ? (
            <p className="success-message" role="status">
              {statusMessage}
            </p>
          ) : null}

          <div className="form-actions">
            <button type="submit" className="button primary" disabled={submitting}>
              {submitting ? 'Registering…' : 'Register project'}
            </button>
          </div>

          <p className="hint">
            Only these repositories can be targeted by tasks. The app never receives access to your
            local filesystem, API keys, or unrelated repositories.
          </p>
        </form>
      </section>

      <section className="section" aria-labelledby="registered-projects-heading">
        <div className="section-header">
          <h2 id="registered-projects-heading">Registered projects</h2>
          <span className="muted small">
            {projects.length} {projects.length === 1 ? 'project' : 'projects'}
          </span>
        </div>

        {removeError ? (
          <Notice tone="danger" title="Project not removed">
            <p>{removeError}</p>
          </Notice>
        ) : null}

        {projects.length === 0 ? (
          <EmptyState
            title="No projects registered"
            description="Add your first repository above. Tasks cannot run until a project exists."
          />
        ) : (
          <div className="project-list">
            {projects.map((project) => {
              const taskCount = tasks.filter((task) => task.projectId === project.id).length
              const removing = removingId === project.id

              return (
                <article className="card project-card" key={project.id}>
                  <div className="project-card-header">
                    <div>
                      <h3><Link className="text-link" to={`/projects/${project.id}`}>{project.name}</Link></h3>
                      <a
                        className="text-link"
                        href={project.repositoryUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {project.repositoryUrl.replace(/^https:\/\/github\.com\//, '')}
                      </a>
                    </div>
                    <span className="badge badge-neutral">{project.defaultBranch}</span>
                  </div>

                  <dl className="meta-list">
                    <div>
                      <dt>Checks</dt>
                      <dd>{project.checksCommand || 'Not set'}</dd>
                    </div>
                    <div>
                      <dt>Registered</dt>
                      <dd>{formatDateTime(project.createdAt)}</dd>
                    </div>
                  </dl>

                  {taskCount > 0 ? (
                    <p className="hint">
                      Used by {taskCount} {taskCount === 1 ? 'task' : 'tasks'}. Delete finished tasks
                      before removing this project.
                    </p>
                  ) : confirmingId === project.id ? (
                    <div
                      className="inline-confirm"
                      role="alertdialog"
                      aria-label={`Remove ${project.name}`}
                    >
                      <p>Remove this project? Its repository is not changed.</p>
                      <div className="button-row">
                        <button
                          type="button"
                          className="button danger"
                          onClick={() => void handleRemove(project.id)}
                          disabled={removing}
                        >
                          {removing ? 'Removing…' : 'Remove project'}
                        </button>
                        <button
                          type="button"
                          className="button secondary"
                          onClick={() => setConfirmingId(null)}
                          disabled={removing}
                        >
                          Keep project
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="button ghost danger-text"
                      onClick={() => {
                        setRemoveError(null)
                        setConfirmingId(project.id)
                      }}
                    >
                      Remove project
                    </button>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
