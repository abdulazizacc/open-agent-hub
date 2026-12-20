import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ApiError, api } from '../api/client'
import type {
  ModelKeySaveProjectResult,
  ModelKeyStatusResponse,
} from '../types'
import { Notice } from './StateViews'

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError || error instanceof Error) {
    return error.message || fallback
  }
  return fallback
}

export function ModelKeyPanel() {
  const [status, setStatus] = useState<ModelKeyStatusResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [results, setResults] = useState<ModelKeySaveProjectResult[] | null>(null)
  const [saving, setSaving] = useState(false)

  const loadStatus = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      setStatus(await api.getModelKeyStatus())
    } catch (error) {
      setLoadError(
        errorMessage(error, 'Could not load the agent model key status.'),
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaveError(null)
    setFieldError(null)
    setResults(null)
    const trimmed = apiKey.trim()
    if (!trimmed) {
      setFieldError('Paste an agent model API key.')
      return
    }
    if (/\s/.test(trimmed)) {
      setFieldError('The model API key must not contain spaces or line breaks.')
      return
    }
    setSaving(true)
    try {
      const response = await api.saveModelKey(trimmed)
      setResults(response.results)
      setApiKey('')
      await loadStatus()
    } catch (error) {
      if (error instanceof ApiError && error.fields?.apiKey) {
        setFieldError(error.fields.apiKey)
      }
      setSaveError(errorMessage(error, 'The model key could not be saved.'))
    } finally {
      setSaving(false)
    }
  }

  const failedCount = results?.filter((result) => !result.ok).length ?? 0

  return (
    <section className="section" aria-labelledby="model-key-heading">
      <div className="section-header">
        <div>
          <h2 id="model-key-heading">Agent model API key</h2>
          <p className="hint">
            Every provider and model needs an API key. Save the key for the provider used by{' '}
            <code>OPEN_AGENT_HUB_MODEL</code> (for <code>opencode</code>, an OpenCode Console API
            key starting with <code>oc_sk_</code>); the workflow stops when no key is saved.
          </p>
        </div>
      </div>

      <div className="card">
        <p className="hint">
          The hub encrypts the key for GitHub and writes it to the repository Actions secret{' '}
          <code>OPEN_AGENT_HUB_MODEL_KEY</code> for every registered project. The hub does not
          store the key, never returns it, and never shows it again. GitHub stores Actions secrets
          write-only.
        </p>

        <form className="form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="model-key-input">Model API key</label>
            <input
              id="model-key-input"
              type="password"
              name="model-api-key"
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value)
                setFieldError(null)
              }}
              placeholder="Paste provider API key"
              autoComplete="new-password"
              spellCheck={false}
              aria-invalid={Boolean(fieldError)}
              aria-describedby={fieldError ? 'model-key-error' : 'model-key-hint'}
              disabled={saving}
            />
            <p id="model-key-hint" className="hint">
              Sent only to this hub over HTTPS. Cleared from the form after a successful save.
            </p>
            {fieldError ? (
              <p id="model-key-error" className="field-error">
                {fieldError}
              </p>
            ) : null}
          </div>

          {saveError ? (
            <Notice tone="danger" title="Model key not saved">
              <p>{saveError}</p>
            </Notice>
          ) : null}

          <div className="form-actions">
            <button type="submit" className="button primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save key to GitHub'}
            </button>
            <button
              type="button"
              className="button secondary"
              onClick={() => void loadStatus()}
              disabled={loading || saving}
            >
              {loading ? 'Refreshing...' : 'Refresh status'}
            </button>
          </div>
        </form>

        {loadError ? (
          <Notice tone="warning" title="Model key status unavailable">
            <p>{loadError}</p>
          </Notice>
        ) : null}

        {results ? (
          <Notice
            tone={failedCount === 0 ? 'success' : 'warning'}
            title={
              failedCount === 0
                ? 'Model key saved'
                : 'Some projects could not be updated'
            }
          >
            {results.length === 0 ? (
              <p>Register a project before saving a model key.</p>
            ) : (
              <ul>
                {results.map((result) => (
                  <li key={result.projectId}>
                    {result.projectName}:{' '}
                    {result.ok
                      ? 'key saved'
                      : result.error?.message ?? 'key not saved'}
                  </li>
                ))}
              </ul>
            )}
          </Notice>
        ) : null}

        {status && status.projects.length > 0 ? (
          <div className="project-list">
            {status.projects.map((project) => (
              <article className="card project-card" key={project.projectId}>
                <div className="project-card-header">
                  <div>
                    <h3>{project.projectName}</h3>
                    <span className="muted small">
                      {project.repositoryUrl.replace(/^https:\/\/github\.com\//, '')}
                    </span>
                  </div>
                  <span
                    className={`badge ${project.configured ? 'badge-neutral' : ''}`}
                  >
                    {project.configured ? 'Key saved' : 'No key saved'}
                  </span>
                </div>
                {project.error ? (
                  <p className="field-error">{project.error.message}</p>
                ) : project.configured && project.updatedAt ? (
                  <p className="hint">Updated {project.updatedAt}</p>
                ) : !project.configured ? (
                  <p className="hint">
                    No API key is saved. Tasks cannot run until a key for the configured provider
                    is saved.
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        ) : null}

        {!loading && !loadError && status && status.projects.length === 0 ? (
          <p className="hint">
            Register a project first; the key is written to each registered repository.
          </p>
        ) : null}
      </div>
    </section>
  )
}
