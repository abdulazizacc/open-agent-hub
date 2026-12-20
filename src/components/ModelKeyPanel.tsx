import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ApiError, api } from '../api/client'
import type {
  ModelKeyProjectStatus,
  ModelKeyProviderStatus,
  ModelKeySaveProjectResult,
  ModelKeyStatusResponse,
  ModelProviderInfo,
} from '../types'
import { Notice } from './StateViews'

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError || error instanceof Error) {
    return error.message || fallback
  }
  return fallback
}

function providerLabel(
  providers: ModelProviderInfo[],
  providerId: string | undefined,
): string {
  if (!providerId) return 'No provider'
  return providers.find((provider) => provider.id === providerId)?.label ?? providerId
}

function StatusBadge({ provider }: { provider: ModelKeyProviderStatus }) {
  if (provider.error) {
    return <span className="badge badge-danger">Status unavailable</span>
  }
  return (
    <span className={`badge ${provider.configured ? 'badge-neutral' : ''}`}>
      {provider.configured ? 'Key saved' : 'No key saved'}
    </span>
  )
}

function ProjectModelStatus({
  project,
  currentProvider,
  providers,
}: {
  project: ModelKeyProjectStatus
  currentProvider: string | undefined
  providers: ModelProviderInfo[]
}) {
  return (
    <article className="card project-card">
      <div className="project-card-header">
        <div>
          <h3>{project.projectName}</h3>
          <span className="muted small">
            {project.repositoryUrl.replace(/^https:\/\/github\.com\//, '')}
          </span>
        </div>
      </div>
      {project.error ? (
        <p className="field-error">{project.error.message}</p>
      ) : (
        <div className="project-list">
          {project.providers.map((provider) => (
            <div key={provider.id} className="card">
              <div className="project-card-header">
                <div>
                  <strong>
                    {provider.label}
                    {currentProvider === provider.id ? ' · active provider' : ''}
                  </strong>
                  <div className="muted small">
                    Secret <code>{provider.secretName}</code>
                  </div>
                </div>
                <StatusBadge provider={provider} />
              </div>
              {provider.error ? (
                <p className="field-error">{provider.error.message}</p>
              ) : provider.configured && provider.updatedAt ? (
                <p className="hint">Updated {provider.updatedAt}</p>
              ) : !provider.configured ? (
                <p className="hint">
                  Save a {provider.label} key above to enable models from this provider.
                </p>
              ) : null}
            </div>
          ))}
        </div>
      )}
      {currentProvider &&
      projectsHasProvider(providers, project, currentProvider) === false ? (
        <p className="hint">The active provider has no saved key for this project yet.</p>
      ) : null}
    </article>
  )
}

function projectsHasProvider(
  _providers: ModelProviderInfo[],
  project: ModelKeyProjectStatus,
  providerId: string,
): boolean {
  const provider = project.providers.find((entry) => entry.id === providerId)
  return Boolean(provider?.configured)
}

export function ModelKeyPanel() {
  const [status, setStatus] = useState<ModelKeyStatusResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [providerId, setProviderId] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | undefined>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [results, setResults] = useState<ModelKeySaveProjectResult[] | null>(null)
  const [saving, setSaving] = useState(false)

  const applyStatus = useCallback((nextStatus: ModelKeyStatusResponse) => {
    setStatus(nextStatus)
    setProviderId((current) => {
      const selected =
        nextStatus.providers.find((provider) => provider.id === current) ??
        nextStatus.providers.find((provider) => provider.id === nextStatus.current?.provider) ??
        nextStatus.providers[0]
      if (selected) {
        setModel((currentModel) =>
          currentModel && current === selected.id ? currentModel : selected.defaultModel,
        )
        return selected.id
      }
      return ''
    })
  }, [])

  const loadStatus = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      applyStatus(await api.getModelKeyStatus())
    } catch (error) {
      setLoadError(errorMessage(error, 'Could not load the agent model configuration.'))
    } finally {
      setLoading(false)
    }
  }, [applyStatus])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const providers = status?.providers ?? []
  const selectedProvider = providers.find((provider) => provider.id === providerId)

  function handleProviderChange(nextId: string) {
    setProviderId(nextId)
    const nextProvider = providers.find((provider) => provider.id === nextId)
    setModel(nextProvider?.defaultModel ?? '')
    setFieldErrors({})
    setSaveError(null)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaveError(null)
    setFieldErrors({})
    setResults(null)
    if (!selectedProvider) return
    const trimmedModel = model.trim()
    const trimmedKey = apiKey.trim()
    const nextErrors: Record<string, string | undefined> = {}
    if (!trimmedModel) nextErrors.model = 'Enter a model id.'
    if (trimmedKey && trimmedKey.length < 8) {
      nextErrors.apiKey = 'The model API key looks too short.'
    }
    if (trimmedKey && /\s/.test(trimmedKey)) {
      nextErrors.apiKey = 'The model API key must not contain spaces or line breaks.'
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors)
      return
    }
    setSaving(true)
    try {
      const response = await api.saveModelKey({
        provider: selectedProvider.id,
        model: trimmedModel,
        ...(trimmedKey ? { apiKey: trimmedKey } : {}),
      })
      setResults(response.results)
      setApiKey('')
      await loadStatus()
    } catch (error) {
      if (error instanceof ApiError && error.fields) {
        setFieldErrors(error.fields)
      }
      setSaveError(errorMessage(error, 'The model configuration could not be saved.'))
    } finally {
      setSaving(false)
    }
  }

  const failedCount = results?.filter((result) => !result.ok).length ?? 0

  return (
    <section className="section" aria-labelledby="model-key-heading">
      <div className="section-header">
        <div>
          <h2 id="model-key-heading">Agent provider engine</h2>
          <p className="hint">
            Choose the provider and model. Saving a key writes it to the provider&apos;s GitHub
            Actions secret for every registered project and writes the active model to{' '}
            <code>OPEN_AGENT_HUB_MODEL_CONFIG</code>. The workflow needs a provider API key for
            every model; there is no keyless path. OpenCode CLI is only the runner, not a model
            provider.
          </p>
        </div>
      </div>

      {status?.current ? (
        <Notice tone="success" title="Active model">
          <p>
            <strong>{providerLabel(status.providers, status.current.provider)}</strong> ·{' '}
            <code>{status.current.model}</code>
            <span className="muted small"> · updated {status.current.updatedAt}</span>
          </p>
        </Notice>
      ) : (
        <Notice tone="warning" title="No active model">
          <p>Save an OpenRouter or Google Gemini key to configure the active model.</p>
        </Notice>
      )}

      <div className="card">
        <p className="hint">
          The hub does not store the API key. GitHub stores Actions secrets write-only, and the
          hub never returns or logs the key. Paste a key to save or rotate it, or leave the key
          blank to switch to a model whose provider key is already saved.
        </p>

        <form className="form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="model-provider-select">Provider</label>
            <select
              id="model-provider-select"
              value={providerId}
              onChange={(event) => handleProviderChange(event.target.value)}
              disabled={saving || loading || providers.length === 0}
              aria-invalid={Boolean(fieldErrors.provider)}
              aria-describedby={fieldErrors.provider ? 'model-provider-error' : undefined}
            >
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.label}
                </option>
              ))}
            </select>
            {fieldErrors.provider ? (
              <p id="model-provider-error" className="field-error">
                {fieldErrors.provider}
              </p>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="model-id-input">Model id</label>
            <input
              id="model-id-input"
              type="text"
              value={model}
              onChange={(event) => {
                setModel(event.target.value)
                setFieldErrors((current) => ({ ...current, model: undefined }))
              }}
              placeholder={selectedProvider?.defaultModel ?? ''}
              autoComplete="off"
              spellCheck={false}
              disabled={saving || loading || !selectedProvider}
              aria-invalid={Boolean(fieldErrors.model)}
              aria-describedby={fieldErrors.model ? 'model-id-error' : 'model-id-hint'}
            />
            <p id="model-id-hint" className="hint">
              Passed to <code>opencode run --model</code>
              {selectedProvider ? (
                <>
                  {' '}
                  · sets {selectedProvider.envNames.map((name) => <code key={name}>{name}</code>)}
                </>
              ) : null}
              .
            </p>
            {fieldErrors.model ? (
              <p id="model-id-error" className="field-error">
                {fieldErrors.model}
              </p>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="model-key-input">
              {selectedProvider ? `${selectedProvider.label} API key` : 'Provider API key'}
            </label>
            <input
              id="model-key-input"
              type="password"
              name="model-api-key"
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value)
                setFieldErrors((current) => ({ ...current, apiKey: undefined }))
              }}
              placeholder={
                selectedProvider
                  ? `Paste ${selectedProvider.keyHint} or leave blank if already saved`
                  : 'Paste provider API key'
              }
              autoComplete="new-password"
              spellCheck={false}
              disabled={saving || loading}
              aria-invalid={Boolean(fieldErrors.apiKey)}
              aria-describedby={fieldErrors.apiKey ? 'model-key-error' : 'model-key-hint'}
            />
            <p id="model-key-hint" className="hint">
              Sent only to this hub over HTTPS and cleared from the form after a successful save.
            </p>
            {fieldErrors.apiKey ? (
              <p id="model-key-error" className="field-error">
                {fieldErrors.apiKey}
              </p>
            ) : null}
          </div>

          {saveError ? (
            <Notice tone="danger" title="Model configuration not saved">
              <p>{saveError}</p>
            </Notice>
          ) : null}

          <div className="form-actions">
            <button
              type="submit"
              className="button primary"
              disabled={saving || loading || !selectedProvider}
            >
              {saving ? 'Saving...' : 'Save key and use model'}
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
          <Notice tone="warning" title="Model configuration unavailable">
            <p>{loadError}</p>
          </Notice>
        ) : null}

        {results ? (
          <Notice
            tone={failedCount === 0 ? 'success' : 'warning'}
            title={
              failedCount === 0
                ? 'Model configuration saved'
                : 'Some projects could not be updated'
            }
          >
            {results.length === 0 ? (
              <p>Register a project before saving a provider key.</p>
            ) : (
              <ul>
                {results.map((result) => (
                  <li key={result.projectId}>
                    {result.projectName}:{' '}
                    {result.ok
                      ? `${result.keySaved ? 'key saved' : 'existing key used'}, active model ${result.model}`
                      : result.error?.message ?? 'not updated'}
                  </li>
                ))}
              </ul>
            )}
          </Notice>
        ) : null}

        {status && status.projects.length > 0 ? (
          <div className="project-list">
            {status.projects.map((project) => (
              <ProjectModelStatus
                key={project.projectId}
                project={project}
                currentProvider={status.current?.provider}
                providers={status.providers}
              />
            ))}
          </div>
        ) : null}

        {!loading && !loadError && status && status.projects.length === 0 ? (
          <p className="hint">
            Register a project first; provider keys and the active model are applied to each
            registered repository.
          </p>
        ) : null}
      </div>
    </section>
  )
}
