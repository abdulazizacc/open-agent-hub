import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ApiError, api } from '../api/client'
import type {
  AgentModelEntry,
  AgentRoutingSettings,
  ModelCredentialInfo,
  ModelPoolCredentialSaveResponse,
  ModelPoolStatusResponse,
  ModelPoolTestResponse,
  ModelProviderInfo,
  ModelValidationStatus,
  DiscoveredModelEntry,
} from '../types'
import { Notice } from './StateViews'

const CAPABILITY_TAGS = ['general', 'coding', 'planning', 'fast', 'simple', 'review', 'docs'] as const
const MAX_TOTAL_ATTEMPT_SECONDS = 8400

interface CredentialFormState {
  provider: string
  slot: string
  label: string
  apiKey: string
}

interface ModelFormState {
  provider: string
  credentialId: string
  modelId: string
  customModel: boolean
  displayName: string
  enabled: boolean
  priority: string
  tags: string[]
}

interface RoutingFormState {
  maxAttempts: string
  fallbackAcrossTags: boolean
  attemptTimeoutSeconds: string
}

interface TestFormState {
  provider: string
  model: string
  customModel: boolean
  apiKey: string
  credentialId: string
  modelEntryId: string
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const firstField = error.fields
      ? Object.values(error.fields).find((value) => Boolean(value))
      : null
    return firstField || error.message || fallback
  }
  if (error instanceof Error) return error.message || fallback
  return fallback
}

function errorFields(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || !error.fields) return {}
  const fields: Record<string, string> = {}
  for (const [key, value] of Object.entries(error.fields)) {
    if (typeof value === 'string' && value) fields[key] = value
  }
  return fields
}

function providerLabel(providers: ModelProviderInfo[], providerId: string): string {
  return providers.find((provider) => provider.id === providerId)?.label ?? providerId
}

function freeModelsForProvider(provider: ModelProviderInfo | undefined): string[] {
  if (!provider) return []
  if (Array.isArray(provider.freeModels) && provider.freeModels.length > 0) {
    return provider.freeModels
  }
  return provider.defaultModel ? [provider.defaultModel] : []
}

function validationLabel(status: ModelValidationStatus): string {
  if (status === 'valid') return 'Verified'
  if (status === 'invalid') return 'Needs attention'
  return 'Not tested'
}

function ValidationBadge({ status }: { status: ModelValidationStatus }) {
  return (
    <span
      className={`badge ${status === 'invalid' ? 'badge-danger' : status === 'valid' ? 'badge-success' : ''}`}
    >
      {validationLabel(status)}
    </span>
  )
}

function ModelRow({
  model,
  providers,
  credentials,
  busy,
  onUpdate,
  onDelete,
}: {
  model: AgentModelEntry
  providers: ModelProviderInfo[]
  credentials: ModelCredentialInfo[]
  busy: boolean
  onUpdate: (
    id: string,
    patch: {
      displayName?: string
      enabled?: boolean
      priority?: number
      tags?: string[]
    },
  ) => Promise<boolean>
  onDelete: (id: string) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [displayName, setDisplayName] = useState(model.displayName)
  const [enabled, setEnabled] = useState(model.enabled)
  const [priority, setPriority] = useState(String(model.priority))
  const [tags, setTags] = useState<string[]>(model.tags)
  const credential = credentials.find((entry) => entry.id === model.credentialId)

  function startEditing() {
    setDisplayName(model.displayName)
    setEnabled(model.enabled)
    setPriority(String(model.priority))
    setTags(model.tags)
    setEditing(true)
  }

  function toggleTag(tag: string) {
    setTags((current) =>
      current.includes(tag) ? current.filter((entry) => entry !== tag) : [...current, tag],
    )
  }

  async function handleSave() {
    const parsedPriority = Number(priority)
    if (!Number.isInteger(parsedPriority) || parsedPriority < 0 || parsedPriority > 9999) {
      return
    }
    const saved = await onUpdate(model.id, {
      displayName: displayName.trim(),
      enabled,
      priority: parsedPriority,
      tags,
    })
    if (saved) setEditing(false)
  }

  return (
    <article className="card">
      <div className="project-card-header">
        <div>
          <strong>{model.displayName}</strong>{' '}
          <code className="small">{model.modelId}</code>
          <div className="muted small">
            {providerLabel(providers, model.provider)} · priority {model.priority} ·{' '}
            {credential
              ? `${credential.label} (slot ${credential.slot})`
              : 'credential missing'}
          </div>
        </div>
        <div className="badge-row">
          <span className={`badge ${model.enabled ? 'badge-success' : ''}`}>
            {model.enabled ? 'Enabled' : 'Disabled'}
          </span>
          <ValidationBadge status={model.validationStatus} />
        </div>
      </div>
      {model.validationMessage ? (
        <p className="hint">{model.validationMessage}</p>
      ) : null}
      {model.tags.length > 0 ? (
        <p className="hint">Capability tags: {model.tags.join(', ')}</p>
      ) : (
        <p className="hint">No capability tags: used as a general fallback by priority.</p>
      )}

      {editing ? (
        <div className="form">
          <div className="field-row">
            <div className="field">
              <label htmlFor={`model-name-${model.id}`}>Display name</label>
              <input
                id={`model-name-${model.id}`}
                type="text"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                disabled={busy}
              />
            </div>
            <div className="field">
              <label htmlFor={`model-priority-${model.id}`}>Priority</label>
              <input
                id={`model-priority-${model.id}`}
                type="number"
                min={0}
                max={9999}
                step={1}
                value={priority}
                onChange={(event) => setPriority(event.target.value)}
                disabled={busy}
              />
            </div>
          </div>
          <div className="field">
            <span>Capability tags</span>
            <div className="button-row">
              {CAPABILITY_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`button small ${tags.includes(tag) ? 'primary' : 'secondary'}`}
                  aria-pressed={tags.includes(tag)}
                  onClick={() => toggleTag(tag)}
                  disabled={busy}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              disabled={busy}
            />
            Enabled for routing
          </label>
          <div className="button-row">
            <button
              type="button"
              className="button primary small"
              onClick={() => void handleSave()}
              disabled={busy}
            >
              Save changes
            </button>
            <button
              type="button"
              className="button secondary small"
              onClick={() => setEditing(false)}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="button-row">
          <button
            type="button"
            className="button secondary small"
            onClick={startEditing}
            disabled={busy}
          >
            Edit model
          </button>
          <button
            type="button"
            className="button ghost danger-text small"
            onClick={() => void onDelete(model.id)}
            disabled={busy}
          >
            Delete model
          </button>
        </div>
      )}
    </article>
  )
}

export function ModelKeyPanel() {
  const [status, setStatus] = useState<ModelPoolStatusResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning' | 'danger' | 'info'; title: string; message: string } | null>(null)

  const [credentialForm, setCredentialForm] = useState<CredentialFormState>({
    provider: '',
    slot: '',
    label: '',
    apiKey: '',
  })
  const [credentialErrors, setCredentialErrors] = useState<Record<string, string>>({})
  const [savingCredential, setSavingCredential] = useState(false)
  const [credentialResults, setCredentialResults] =
    useState<ModelPoolCredentialSaveResponse | null>(null)

  const [modelForm, setModelForm] = useState<ModelFormState>({
    provider: '',
    credentialId: '',
    modelId: '',
    customModel: false,
    displayName: '',
    enabled: true,
    priority: '100',
    tags: [],
  })
  const [modelErrors, setModelErrors] = useState<Record<string, string>>({})
  const [savingModel, setSavingModel] = useState(false)
  const [modelBusy, setModelBusy] = useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<Record<string, DiscoveredModelEntry[]>>({})
  const [discoveringModels, setDiscoveringModels] = useState(false)
  const [discoverMessage, setDiscoverMessage] = useState<string | null>(null)
  const [discoverKey, setDiscoverKey] = useState('')

  const [routingForm, setRoutingForm] = useState<RoutingFormState>({
    maxAttempts: '3',
    fallbackAcrossTags: true,
    attemptTimeoutSeconds: '1800',
  })
  const [routingErrors, setRoutingErrors] = useState<Record<string, string>>({})
  const [savingRouting, setSavingRouting] = useState(false)

  const [testForm, setTestForm] = useState<TestFormState>({
    provider: '',
    model: '',
    customModel: false,
    apiKey: '',
    credentialId: '',
    modelEntryId: '',
  })
  const [testErrors, setTestErrors] = useState<Record<string, string>>({})
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ModelPoolTestResponse | null>(null)

  const applyStatus = useCallback(
    (next: ModelPoolStatusResponse, syncRouting = false) => {
      setStatus(next)
      const firstProvider = next.providers[0]
      setCredentialForm((current) => ({
        ...current,
        provider: next.providers.some((provider) => provider.id === current.provider)
          ? current.provider
          : firstProvider?.id ?? '',
      }))
      setModelForm((current) => {
        const provider =
          next.providers.find((entry) => entry.id === current.provider) ?? firstProvider
        const providerId = provider?.id ?? ''
        const providerCredentials = next.credentials.filter(
          (credential) => credential.provider === providerId,
        )
        const credentialId = providerCredentials.some(
          (credential) => credential.id === current.credentialId,
        )
          ? current.credentialId
          : providerCredentials[0]?.id ?? ''
        const freeModels = freeModelsForProvider(provider)
        const fallbackModel = freeModels[0] ?? provider?.defaultModel ?? ''
        const modelId = current.modelId || fallbackModel
        return {
          ...current,
          provider: providerId,
          credentialId,
          modelId,
          customModel: current.modelId
            ? current.customModel || !freeModels.includes(modelId)
            : false,
        }
      })
      setTestForm((current) => {
        const provider =
          next.providers.find((entry) => entry.id === current.provider) ?? firstProvider
        const freeModels = freeModelsForProvider(provider)
        const fallbackModel = freeModels[0] ?? provider?.defaultModel ?? ''
        const model = current.model || fallbackModel
        return {
          ...current,
          provider: provider?.id ?? '',
          model,
          customModel: current.model
            ? current.customModel || !freeModels.includes(model)
            : false,
        }
      })
      if (syncRouting) {
        setRoutingForm({
          maxAttempts: String(next.routing.maxAttempts),
          fallbackAcrossTags: next.routing.fallbackAcrossTags,
          attemptTimeoutSeconds: String(next.routing.attemptTimeoutSeconds),
        })
      }
    },
    [],
  )

  const loadStatus = useCallback(
    async (syncRouting = false) => {
      setLoading(true)
      setLoadError(null)
      try {
        const next = await api.getModelPoolStatus()
        applyStatus(next, syncRouting)
      } catch (error) {
        setLoadError(errorMessage(error, 'Could not load the model pool.'))
      } finally {
        setLoading(false)
      }
    },
    [applyStatus],
  )

  useEffect(() => {
    void loadStatus(true)
  }, [loadStatus])

  const providers = status?.providers ?? []
  const credentials = status?.credentials ?? []
  const models = status?.models ?? []
  const selectedCredentialProvider = providers.find(
    (provider) => provider.id === credentialForm.provider,
  )
  const modelFormProvider = providers.find((provider) => provider.id === modelForm.provider)
  const liveModelsForForm = discoveredModels[modelForm.provider] ?? []
  const modelFormFreeModels =
    liveModelsForForm.length > 0
      ? liveModelsForForm.map((entry) => entry.modelId)
      : freeModelsForProvider(modelFormProvider)
  const modelFormCredentials = credentials.filter(
    (credential) => credential.provider === modelForm.provider,
  )
  const testProvider = providers.find((provider) => provider.id === testForm.provider)
  const testFormFreeModels = freeModelsForProvider(testProvider)
  const testCredentials = credentials.filter(
    (credential) => credential.provider === testForm.provider,
  )
  const testModels = models.filter((model) => model.provider === testForm.provider)
  const enabledModels = models.filter((model) => model.enabled)
  const enabledWithCredential = enabledModels.filter((model) =>
    credentials.some((credential) => credential.id === model.credentialId),
  )
  const poolReady = enabledWithCredential.length > 0

  function updateModelForm(field: 'provider' | 'credentialId' | 'modelId' | 'displayName' | 'priority' | 'enabled', value: string | boolean) {
    setModelForm((current) => {
      if (field === 'provider' && typeof value === 'string') {
        const provider = providers.find((entry) => entry.id === value)
        const matchingCredentials = credentials.filter(
          (credential) => credential.provider === value,
        )
        return {
          ...current,
          provider: value,
          credentialId: matchingCredentials.some(
            (credential) => credential.id === current.credentialId,
          )
            ? current.credentialId
            : matchingCredentials[0]?.id ?? '',
          modelId: freeModelsForProvider(provider)[0] ?? provider?.defaultModel ?? '',
          customModel: false,
        }
      }
      return { ...current, [field]: value }
    })
    setModelErrors((current) => ({ ...current, [field]: '' }))
  }

  function selectModelPreset(value: string) {
    setModelForm((current) => {
      if (value === '__custom__') {
        return { ...current, customModel: true, modelId: '' }
      }
      return { ...current, customModel: false, modelId: value }
    })
    setModelErrors((current) => ({ ...current, modelId: '' }))
  }

  async function handleDiscoverModels() {
    if (!modelForm.provider) return
    setDiscoveringModels(true)
    setDiscoverMessage(null)
    try {
      const response = await api.discoverProviderModels({
        provider: modelForm.provider,
        ...(discoverKey.trim() ? { apiKey: discoverKey.trim() } : {}),
      })
      setDiscoverMessage(response.message)
      if (response.ok && response.models.length > 0) {
        setDiscoveredModels((current) => ({
          ...current,
          [modelForm.provider]: response.models,
        }))
        setModelForm((current) => ({
          ...current,
          modelId: response.models[0].modelId,
          customModel: false,
        }))
        setDiscoverKey('')
      }
    } catch (error) {
      setDiscoverMessage(errorMessage(error, 'Could not fetch live models.'))
    } finally {
      setDiscoveringModels(false)
    }
  }

  function toggleModelTag(tag: string) {
    setModelForm((current) => ({
      ...current,
      tags: current.tags.includes(tag)
        ? current.tags.filter((entry) => entry !== tag)
        : [...current.tags, tag],
    }))
    setModelErrors((current) => ({ ...current, tags: '' }))
  }

  async function handleCredentialSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setCredentialErrors({})
    setCredentialResults(null)
    setNotice(null)
    const trimmedKey = credentialForm.apiKey.trim()
    const nextErrors: Record<string, string> = {}
    if (!credentialForm.provider) nextErrors.provider = 'Choose a provider.'
    if (!trimmedKey) nextErrors.apiKey = 'Paste the provider API key.'
    if (Object.keys(nextErrors).length > 0) {
      setCredentialErrors(nextErrors)
      return
    }
    setSavingCredential(true)
    try {
      const response = await api.saveModelCredential({
        provider: credentialForm.provider,
        ...(credentialForm.slot ? { slot: Number(credentialForm.slot) } : {}),
        ...(credentialForm.label.trim() ? { label: credentialForm.label.trim() } : {}),
        apiKey: trimmedKey,
      })
      setCredentialResults(response)
      setCredentialForm((current) => ({ ...current, apiKey: '', label: '', slot: '' }))
      await loadStatus()
      if (response.stored) {
        const failed = response.results.filter((result) => !result.ok).length
        setNotice({
          tone: failed === 0 ? 'success' : 'warning',
          title: failed === 0 ? 'Provider key saved' : 'Provider key partially saved',
          message:
            failed === 0
              ? `Saved ${response.credential?.label ?? 'the credential'} to GitHub Actions secrets and added ${response.discoveredCount ?? 0} available free models. The raw key is not stored in the hub.`
              : 'The hub secret was saved, but some project metadata could not be validated. Check the results below.',
        })
      } else {
        setNotice({
          tone: 'danger',
          title: 'Provider key not saved',
          message: 'GitHub could not store the hub repository Actions secret. Check the error below.',
        })
      }
    } catch (error) {
      setCredentialErrors(errorFields(error))
      setNotice({
        tone: 'danger',
        title: 'Provider key not saved',
        message: errorMessage(error, 'The provider key could not be saved.'),
      })
    } finally {
      setSavingCredential(false)
    }
  }

  async function handleModelSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setModelErrors({})
    setNotice(null)
    const nextErrors: Record<string, string> = {}
    if (!modelForm.provider) nextErrors.provider = 'Choose a provider.'
    if (!modelForm.credentialId) {
      nextErrors.credentialId = 'Save a provider key first, then choose its credential.'
    }
    if (!modelForm.modelId.trim()) nextErrors.modelId = 'Enter a model id.'
    const parsedPriority = Number(modelForm.priority)
    if (!Number.isInteger(parsedPriority) || parsedPriority < 0 || parsedPriority > 9999) {
      nextErrors.priority = 'Priority must be a whole number between 0 and 9999.'
    }
    if (Object.keys(nextErrors).length > 0) {
      setModelErrors(nextErrors)
      return
    }
    setSavingModel(true)
    try {
      await api.saveAgentModel({
        provider: modelForm.provider,
        credentialId: modelForm.credentialId,
        modelId: modelForm.modelId.trim(),
        ...(modelForm.displayName.trim()
          ? { displayName: modelForm.displayName.trim() }
          : {}),
        enabled: modelForm.enabled,
        priority: parsedPriority,
        tags: modelForm.tags,
      })
      setModelForm((current) => ({
        ...current,
        modelId: modelFormFreeModels[0] ?? modelFormProvider?.defaultModel ?? '',
        customModel: false,
        displayName: '',
      }))
      await loadStatus()
      setNotice({
        tone: 'success',
        title: 'Model added',
        message: 'The model entry is saved and can be used for task routing.',
      })
    } catch (error) {
      setModelErrors(errorFields(error))
      setNotice({
        tone: 'danger',
        title: 'Model not added',
        message: errorMessage(error, 'The model entry could not be saved.'),
      })
    } finally {
      setSavingModel(false)
    }
  }

  async function handleRoutingSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setRoutingErrors({})
    setNotice(null)
    const maxAttempts = Number(routingForm.maxAttempts)
    const timeout = Number(routingForm.attemptTimeoutSeconds)
    const nextErrors: Record<string, string> = {}
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
      nextErrors.maxAttempts = 'Choose between 1 and 5 attempts.'
    }
    if (!Number.isInteger(timeout) || timeout < 30 || timeout > 3600) {
      nextErrors.attemptTimeoutSeconds = 'Choose a timeout between 30 and 3600 seconds.'
    }
    if (
      !nextErrors.maxAttempts &&
      !nextErrors.attemptTimeoutSeconds &&
      maxAttempts * timeout > MAX_TOTAL_ATTEMPT_SECONDS
    ) {
      nextErrors.attemptTimeoutSeconds = 'Maximum attempts times attempt timeout must be at most 140 minutes.'
    }
    if (Object.keys(nextErrors).length > 0) {
      setRoutingErrors(nextErrors)
      return
    }
    setSavingRouting(true)
    try {
      const response = await api.saveAgentRouting({
        maxAttempts,
        fallbackAcrossTags: routingForm.fallbackAcrossTags,
        attemptTimeoutSeconds: timeout,
      })
      applyRouting(response.routing)
      await loadStatus()
      setNotice({
        tone: 'success',
        title: 'Routing saved',
        message: 'New task runs will use these retry and timeout settings.',
      })
    } catch (error) {
      setRoutingErrors(errorFields(error))
      setNotice({
        tone: 'danger',
        title: 'Routing not saved',
        message: errorMessage(error, 'The routing settings could not be saved.'),
      })
    } finally {
      setSavingRouting(false)
    }
  }

  function applyRouting(routing: AgentRoutingSettings) {
    setRoutingForm({
      maxAttempts: String(routing.maxAttempts),
      fallbackAcrossTags: routing.fallbackAcrossTags,
      attemptTimeoutSeconds: String(routing.attemptTimeoutSeconds),
    })
  }

  async function handleTestSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setTestErrors({})
    setTestResult(null)
    setNotice(null)
    const trimmedKey = testForm.apiKey.trim()
    const nextErrors: Record<string, string> = {}
    if (!testForm.provider) nextErrors.provider = 'Choose a provider.'
    if (!testForm.model.trim()) nextErrors.model = 'Enter a model id.'
    if (!trimmedKey) nextErrors.apiKey = 'Paste the provider API key to test.'
    if (Object.keys(nextErrors).length > 0) {
      setTestErrors(nextErrors)
      return
    }
    setTesting(true)
    try {
      const result = await api.testModelConnection({
        provider: testForm.provider,
        model: testForm.model.trim(),
        apiKey: trimmedKey,
        ...(testForm.credentialId ? { credentialId: testForm.credentialId } : {}),
        ...(testForm.modelEntryId ? { modelEntryId: testForm.modelEntryId } : {}),
      })
      setTestResult(result)
      setTestForm((current) => ({ ...current, apiKey: '' }))
      if (testForm.credentialId || testForm.modelEntryId) {
        await loadStatus()
      }
    } catch (error) {
      setTestErrors(errorFields(error))
    } finally {
      setTesting(false)
    }
  }

  async function handleUpdateModel(
    id: string,
    patch: {
      displayName?: string
      enabled?: boolean
      priority?: number
      tags?: string[]
    },
  ): Promise<boolean> {
    setModelBusy(true)
    setNotice(null)
    try {
      await api.updateAgentModel(id, patch)
      await loadStatus()
      setNotice({
        tone: 'success',
        title: 'Model updated',
        message: 'The model entry changes are saved.',
      })
      return true
    } catch (error) {
      setNotice({
        tone: 'danger',
        title: 'Model not updated',
        message: errorMessage(error, 'The model entry could not be updated.'),
      })
      return false
    } finally {
      setModelBusy(false)
    }
  }

  async function handleDeleteModel(id: string) {
    setModelBusy(true)
    setNotice(null)
    try {
      await api.deleteAgentModel(id)
      await loadStatus()
      setNotice({
        tone: 'success',
        title: 'Model removed',
        message: 'The model entry was deleted from the routing pool.',
      })
    } catch (error) {
      setNotice({
        tone: 'danger',
        title: 'Model not removed',
        message: errorMessage(error, 'The model entry could not be deleted.'),
      })
    } finally {
      setModelBusy(false)
    }
  }

  return (
    <section className="section" aria-labelledby="model-pool-heading">
      <div className="section-header">
        <div>
          <h2 id="model-pool-heading">Model pool and routing</h2>
          <p className="hint">
            Save up to three write-only API keys per provider, then add the provider models the
            hub may route tasks to. Free models (including OpenCode&apos;s free models such as
            opencode/deepseek-v4.1-flash-free) are listed by default; you can still enter a
            custom model id by hand when needed. The hub only stores metadata and a masked key
            hint in its database; raw keys are written to GitHub Actions secrets and never
            returned here. Each task routes by capability tags, enabled state, and priority,
            then falls back on rate limits, transient provider errors, timeouts, and unavailable
            models.
          </p>
        </div>
      </div>

      {notice ? (
        <Notice tone={notice.tone} title={notice.title}>
          <p>{notice.message}</p>
        </Notice>
      ) : null}

      {loading && !status ? (
        <Notice tone="info" title="Loading model pool">
          <p>Reading saved provider metadata and repository key status...</p>
        </Notice>
      ) : null}

      {loadError ? (
        <Notice tone="warning" title="Model pool unavailable">
          <p>{loadError}</p>
        </Notice>
      ) : null}

      {status ? (
        <>
          {poolReady ? (
            <Notice tone="success" title="Model pool ready">
              <p>
                {enabledWithCredential.length} enabled model
                {enabledWithCredential.length === 1 ? '' : 's'} can be routed for tasks. Raw
                provider keys stay in GitHub Actions secrets.
              </p>
            </Notice>
          ) : credentials.length === 0 ? (
            <Notice tone="warning" title="No provider keys saved">
              <p>
                Save an OpenCode, OpenRouter, Google Gemini, NVIDIA NIM, or Groq API key below.
                Keys are write-only and are never stored in the hub database.
              </p>
            </Notice>
          ) : (
            <Notice tone="warning" title="No enabled models">
              <p>
                Add at least one enabled model entry that uses a saved provider credential.
                Disabled models are skipped during routing.
              </p>
            </Notice>
          )}

          <div className="card">
            <div className="card-heading">
              <h3 className="card-title">Provider credentials</h3>
              <span className="muted small">
                {credentials.length} saved · up to {providers.length * 3} slots
              </span>
            </div>
            <p className="hint">
              Each provider supports three credential slots. Slot 1 uses the original Actions
              secret name; slots 2 and 3 add a numeric suffix. Saving the same slot rotates that
              credential. Rotate a key by selecting its slot and pasting a new key.
            </p>
            <div className="button-row" style={{ marginBottom: '0.75rem' }}>
              {providers.map((provider) => {
                const count = credentials.filter((c) => c.provider === provider.id).length
                return (
                  <button
                    key={provider.id}
                    type="button"
                    className={`button small ${credentialForm.provider === provider.id ? 'primary' : 'secondary'}`}
                    onClick={() => {
                      setCredentialForm((current) => ({ ...current, provider: provider.id }))
                      setCredentialErrors({})
                    }}
                  >
                    {provider.label} ({count}/{provider.maxCredentials ?? 3})
                  </button>
                )
              })}
            </div>
            {credentials.length === 0 ? (
              <p className="muted">No provider credentials are saved yet.</p>
            ) : (
              <div className="project-list">
                {credentials.map((credential) => (
                  <div key={credential.id} className="card">
                    <div className="project-card-header">
                      <div>
                        <strong>
                          {providerLabel(providers, credential.provider)} · {credential.label}
                        </strong>
                        <div className="muted small">
                          Slot {credential.slot} · <code>{credential.keyHint}</code> · secret{' '}
                          <code>{credential.secretName}</code>
                        </div>
                      </div>
                      <ValidationBadge status={credential.validationStatus} />
                    </div>
                    {credential.validationMessage ? (
                      <p className="hint">{credential.validationMessage}</p>
                    ) : null}
                  </div>
                ))}
              </div>
            )}

            <form className="form" onSubmit={handleCredentialSubmit} noValidate>
              <h4>Save or rotate a provider key</h4>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="pool-credential-provider">Provider</label>
                  <select
                    id="pool-credential-provider"
                    value={credentialForm.provider}
                    onChange={(event) => {
                      setCredentialForm((current) => ({
                        ...current,
                        provider: event.target.value,
                      }))
                      setCredentialErrors({})
                    }}
                    disabled={savingCredential || loading || providers.length === 0}
                    aria-invalid={Boolean(credentialErrors.provider)}
                  >
                    {providers.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.label}
                      </option>
                    ))}
                  </select>
                  {credentialErrors.provider ? (
                    <p className="field-error">{credentialErrors.provider}</p>
                  ) : null}
                </div>
                <div className="field">
                  <label htmlFor="pool-credential-slot">Credential slot</label>
                  <select
                    id="pool-credential-slot"
                    value={credentialForm.slot}
                    onChange={(event) =>
                      setCredentialForm((current) => ({
                        ...current,
                        slot: event.target.value,
                      }))
                    }
                    disabled={savingCredential || loading}
                  >
                    <option value="">Auto (next free slot)</option>
                    <option value="1">Slot 1 (base secret)</option>
                    <option value="2">Slot 2 (_2 secret)</option>
                    <option value="3">Slot 3 (_3 secret)</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="pool-credential-label">Label (optional)</label>
                <input
                  id="pool-credential-label"
                  type="text"
                  value={credentialForm.label}
                  onChange={(event) =>
                    setCredentialForm((current) => ({
                      ...current,
                      label: event.target.value,
                    }))
                  }
                  placeholder={`${selectedCredentialProvider?.label ?? 'Provider'} key`}
                  autoComplete="off"
                  disabled={savingCredential || loading}
                  aria-invalid={Boolean(credentialErrors.label)}
                />
                {credentialErrors.label ? (
                  <p className="field-error">{credentialErrors.label}</p>
                ) : null}
              </div>
              <div className="field">
                <label htmlFor="pool-credential-key">
                  {selectedCredentialProvider
                    ? `${selectedCredentialProvider.label} API key`
                    : 'Provider API key'}
                </label>
                <input
                  id="pool-credential-key"
                  type="password"
                  name="pool-provider-api-key"
                  value={credentialForm.apiKey}
                  onChange={(event) => {
                    setCredentialForm((current) => ({
                      ...current,
                      apiKey: event.target.value,
                    }))
                    setCredentialErrors((current) => ({ ...current, apiKey: '' }))
                  }}
                  placeholder={
                    selectedCredentialProvider
                      ? `Paste ${selectedCredentialProvider.keyHint} key`
                      : 'Paste provider API key'
                  }
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={savingCredential || loading}
                  aria-invalid={Boolean(credentialErrors.apiKey)}
                />
                <p className="hint">
                  The key is sent only to this hub over HTTPS, written to GitHub Actions
                  secrets, and cleared from the form after saving.
                </p>
                {credentialErrors.apiKey ? (
                  <p className="field-error">{credentialErrors.apiKey}</p>
                ) : null}
              </div>
              <div className="form-actions">
                <button
                  type="submit"
                  className="button primary"
                  disabled={savingCredential || loading || !credentialForm.provider}
                >
                  {savingCredential ? 'Saving...' : 'Save provider key'}
                </button>
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void loadStatus(true)}
                  disabled={loading || savingCredential || savingModel || savingRouting || testing}
                >
                  {loading ? 'Refreshing...' : 'Refresh status'}
                </button>
              </div>
            </form>

            {credentialResults ? (
              <Notice
                tone={
                  credentialResults.stored &&
                  credentialResults.results.every((result) => result.ok)
                    ? 'success'
                    : 'warning'
                }
                title={
                  credentialResults.stored
                    ? 'Credential save result'
                    : 'Credential was not saved'
                }
              >
                {credentialResults.results.length === 0 ? (
                  <p>
                    Saved metadata for future projects; register a project to write the GitHub
                    Actions secret.
                  </p>
                ) : (
                  <ul>
                    {credentialResults.results.map((result) => (
                      <li key={result.projectId ?? result.secretName}>
                        {result.projectName ?? 'Hub repository'}:{' '}
                        {result.ok
                          ? `${result.keySaved ? 'key saved' : 'existing key used'} to ${result.secretName}`
                          : result.error?.message ?? 'not updated'}
                      </li>
                    ))}
                  </ul>
                )}
              </Notice>
            ) : null}
          </div>

          <div className="card">
            <div className="card-heading">
              <h3 className="card-title">Models</h3>
              <span className="muted small">
                {models.length} entr{models.length === 1 ? 'y' : 'ies'} · {enabledModels.length}{' '}
                enabled
              </span>
            </div>
            {models.length === 0 ? (
              <p className="muted">
                No model entries yet. Add a model and choose a saved provider credential.
              </p>
            ) : (
              <div className="project-list">
                {models.map((model) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    providers={providers}
                    credentials={credentials}
                    busy={modelBusy || loading}
                    onUpdate={handleUpdateModel}
                    onDelete={handleDeleteModel}
                  />
                ))}
              </div>
            )}

            <form className="form" onSubmit={handleModelSubmit} noValidate>
              <h4>Add a model entry</h4>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="pool-model-provider">Provider</label>
                  <select
                    id="pool-model-provider"
                    value={modelForm.provider}
                    onChange={(event) => updateModelForm('provider', event.target.value)}
                    disabled={savingModel || loading || providers.length === 0}
                    aria-invalid={Boolean(modelErrors.provider)}
                  >
                    {providers.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.label}
                      </option>
                    ))}
                  </select>
                  {modelErrors.provider ? (
                    <p className="field-error">{modelErrors.provider}</p>
                  ) : null}
                </div>
                <div className="field">
                  <label htmlFor="pool-model-credential">Credential</label>
                  <select
                    id="pool-model-credential"
                    value={modelForm.credentialId}
                    onChange={(event) => updateModelForm('credentialId', event.target.value)}
                    disabled={savingModel || loading || modelFormCredentials.length === 0}
                    aria-invalid={Boolean(modelErrors.credentialId)}
                  >
                    {modelFormCredentials.length === 0 ? (
                      <option value="">Save a provider key first</option>
                    ) : null}
                    {modelFormCredentials.map((credential) => (
                      <option key={credential.id} value={credential.id}>
                        Slot {credential.slot} · {credential.label} ({credential.keyHint})
                      </option>
                    ))}
                  </select>
                  {modelErrors.credentialId ? (
                    <p className="field-error">{modelErrors.credentialId}</p>
                  ) : null}
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor={modelForm.customModel ? 'pool-model-id' : 'pool-model-preset'}>
                    Model
                  </label>
                  {modelForm.customModel || modelFormFreeModels.length === 0 ? (
                    <>
                      <input
                        id="pool-model-id"
                        type="text"
                        value={modelForm.modelId}
                        onChange={(event) =>
                          updateModelForm('modelId', event.target.value)
                        }
                        placeholder={modelFormProvider?.defaultModel ?? ''}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={savingModel || loading}
                        aria-invalid={Boolean(modelErrors.modelId)}
                      />
                      {modelFormFreeModels.length > 0 ? (
                        <button
                          type="button"
                          className="button secondary small"
                          onClick={() => selectModelPreset(modelFormFreeModels[0])}
                          disabled={savingModel || loading}
                        >
                          Use a free model
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <select
                      id="pool-model-preset"
                      value={
                        modelFormFreeModels.includes(modelForm.modelId)
                          ? modelForm.modelId
                          : modelFormFreeModels[0]
                      }
                      onChange={(event) => selectModelPreset(event.target.value)}
                      disabled={savingModel || loading}
                      aria-invalid={Boolean(modelErrors.modelId)}
                    >
                      {modelFormFreeModels.map((modelId) => (
                        <option key={modelId} value={modelId}>
                          {modelId}
                        </option>
                      ))}
                      <option value="__custom__">Custom model id (enter manually)...</option>
                    </select>
                  )}
                  <p className="hint">
                    Free models are listed by default. Use Fetch live models to load the latest
                    catalog, or choose custom to enter another model id by hand.
                  </p>
                  <div className="button-row" style={{ marginTop: '0.35rem' }}>
                    {!modelFormProvider?.supportsPublicCatalog ? (
                      <input
                        type="password"
                        value={discoverKey}
                        onChange={(event) => setDiscoverKey(event.target.value)}
                        placeholder={`Optional ${modelFormProvider?.label ?? 'provider'} key to list live models`}
                        autoComplete="new-password"
                        spellCheck={false}
                        disabled={discoveringModels || savingModel || loading}
                        style={{ flex: 1, minWidth: '180px' }}
                      />
                    ) : null}
                    <button
                      type="button"
                      className="button secondary small"
                      onClick={() => void handleDiscoverModels()}
                      disabled={discoveringModels || savingModel || loading || !modelForm.provider}
                    >
                      {discoveringModels ? 'Fetching...' : 'Fetch live models'}
                    </button>
                  </div>
                  {discoverMessage ? (
                    <p className="hint" style={{ marginTop: '0.25rem' }}>
                      {discoverMessage}
                    </p>
                  ) : null}
                  {modelErrors.modelId ? (
                    <p className="field-error">{modelErrors.modelId}</p>
                  ) : null}
                </div>
                <div className="field">
                  <label htmlFor="pool-model-display-name">Display name (optional)</label>
                  <input
                    id="pool-model-display-name"
                    type="text"
                    value={modelForm.displayName}
                    onChange={(event) => updateModelForm('displayName', event.target.value)}
                    placeholder="DeepSeek Flash"
                    autoComplete="off"
                    disabled={savingModel || loading}
                    aria-invalid={Boolean(modelErrors.displayName)}
                  />
                  {modelErrors.displayName ? (
                    <p className="field-error">{modelErrors.displayName}</p>
                  ) : null}
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="pool-model-priority">Priority (lower runs first)</label>
                  <input
                    id="pool-model-priority"
                    type="number"
                    min={0}
                    max={9999}
                    step={1}
                    value={modelForm.priority}
                    onChange={(event) => updateModelForm('priority', event.target.value)}
                    disabled={savingModel || loading}
                    aria-invalid={Boolean(modelErrors.priority)}
                  />
                  {modelErrors.priority ? (
                    <p className="field-error">{modelErrors.priority}</p>
                  ) : null}
                </div>
                <div className="field">
                  <span>Enabled</span>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={modelForm.enabled}
                      onChange={(event) =>
                        updateModelForm('enabled', event.target.checked)
                      }
                      disabled={savingModel || loading}
                    />
                    Eligible for routing
                  </label>
                </div>
              </div>
              <div className="field">
                <span>Capability tags</span>
                <div className="button-row">
                  {CAPABILITY_TAGS.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className={`button small ${modelForm.tags.includes(tag) ? 'primary' : 'secondary'}`}
                      aria-pressed={modelForm.tags.includes(tag)}
                      onClick={() => toggleModelTag(tag)}
                      disabled={savingModel || loading}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
                <p className="hint">
                  Models with matching tags are tried before other enabled models. A model with
                  no tags or the general tag matches any task.
                </p>
                {modelErrors.tags ? (
                  <p className="field-error">{modelErrors.tags}</p>
                ) : null}
              </div>
              <div className="form-actions">
                <button
                  type="submit"
                  className="button primary"
                  disabled={
                    savingModel ||
                    loading ||
                    !modelForm.provider ||
                    !modelForm.credentialId
                  }
                >
                  {savingModel ? 'Saving...' : 'Add model'}
                </button>
              </div>
            </form>
          </div>

          <div className="card">
            <div className="card-heading">
              <h3 className="card-title">Routing and retry limits</h3>
              <span className="muted small">
                Task routing automatically tries eligible models in order.
              </span>
            </div>
            <form className="form" onSubmit={handleRoutingSubmit} noValidate>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="pool-routing-attempts">Maximum attempts per task</label>
                  <input
                    id="pool-routing-attempts"
                    type="number"
                    min={1}
                    max={5}
                    step={1}
                    value={routingForm.maxAttempts}
                    onChange={(event) => {
                      setRoutingForm((current) => ({
                        ...current,
                        maxAttempts: event.target.value,
                      }))
                      setRoutingErrors((current) => ({ ...current, maxAttempts: '' }))
                    }}
                    disabled={savingRouting || loading}
                    aria-invalid={Boolean(routingErrors.maxAttempts)}
                  />
                  <p className="hint">Bounded between 1 and 5 model attempts.</p>
                  {routingErrors.maxAttempts ? (
                    <p className="field-error">{routingErrors.maxAttempts}</p>
                  ) : null}
                </div>
                <div className="field">
                  <label htmlFor="pool-routing-timeout">Attempt timeout (seconds)</label>
                  <input
                    id="pool-routing-timeout"
                    type="number"
                    min={30}
                    max={3600}
                    step={1}
                    value={routingForm.attemptTimeoutSeconds}
                    onChange={(event) => {
                      setRoutingForm((current) => ({
                        ...current,
                        attemptTimeoutSeconds: event.target.value,
                      }))
                      setRoutingErrors((current) => ({
                        ...current,
                        attemptTimeoutSeconds: '',
                      }))
                    }}
                    disabled={savingRouting || loading}
                    aria-invalid={Boolean(routingErrors.attemptTimeoutSeconds)}
                  />
                  <p className="hint">
                    Idle or timed-out attempts fall back to the next model. Attempts × timeout must
                    stay within 140 minutes.
                  </p>
                  {routingErrors.attemptTimeoutSeconds ? (
                    <p className="field-error">{routingErrors.attemptTimeoutSeconds}</p>
                  ) : null}
                </div>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={routingForm.fallbackAcrossTags}
                  onChange={(event) =>
                    setRoutingForm((current) => ({
                      ...current,
                      fallbackAcrossTags: event.target.checked,
                    }))
                  }
                  disabled={savingRouting || loading}
                />
                Fall back to enabled models without matching capability tags
              </label>
              <div className="form-actions">
                <button
                  type="submit"
                  className="button primary"
                  disabled={savingRouting || loading}
                >
                  {savingRouting ? 'Saving...' : 'Save routing settings'}
                </button>
              </div>
            </form>
          </div>

          <div className="card">
            <div className="card-heading">
              <h3 className="card-title">Test connection</h3>
              <span className="muted small">
                Checks the key and model id with the provider without revealing the key.
              </span>
            </div>
            <p className="hint">
              The hub cannot read write-only GitHub Actions secrets back. Paste the key for this
              check; it is used only for this request and cleared from the form afterward.
              Configuration problems (invalid key, unavailable model) are reported separately
              from temporary provider failures (rate limits, timeouts, service errors).
            </p>
            <form className="form" onSubmit={handleTestSubmit} noValidate>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="pool-test-provider">Provider</label>
                  <select
                    id="pool-test-provider"
                    value={testForm.provider}
                    onChange={(event) => {
                      const value = event.target.value
                      const provider = providers.find((entry) => entry.id === value)
                      const matchingCredentials = credentials.filter(
                        (credential) => credential.provider === value,
                      )
                      setTestForm((current) => ({
                        ...current,
                        provider: value,
                        model: freeModelsForProvider(provider)[0] ?? provider?.defaultModel ?? '',
                        customModel: false,
                        credentialId: matchingCredentials[0]?.id ?? '',
                        modelEntryId: '',
                      }))
                      setTestErrors({})
                      setTestResult(null)
                    }}
                    disabled={testing || loading || providers.length === 0}
                    aria-invalid={Boolean(testErrors.provider)}
                  >
                    {providers.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.label}
                      </option>
                    ))}
                  </select>
                  {testErrors.provider ? (
                    <p className="field-error">{testErrors.provider}</p>
                  ) : null}
                </div>
                <div className="field">
                  <label htmlFor={testForm.customModel ? 'pool-test-model' : 'pool-test-model-preset'}>
                    Model
                  </label>
                  {testForm.customModel || testFormFreeModels.length === 0 ? (
                    <>
                      <input
                        id="pool-test-model"
                        type="text"
                        value={testForm.model}
                        onChange={(event) => {
                          setTestForm((current) => ({
                            ...current,
                            model: event.target.value,
                            customModel: true,
                          }))
                          setTestErrors((current) => ({ ...current, model: '' }))
                        }}
                        placeholder={testProvider?.defaultModel ?? ''}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={testing || loading}
                        aria-invalid={Boolean(testErrors.model)}
                      />
                      {testFormFreeModels.length > 0 ? (
                        <button
                          type="button"
                          className="button secondary small"
                          onClick={() => {
                            setTestForm((current) => ({
                              ...current,
                              model: testFormFreeModels[0],
                              customModel: false,
                            }))
                            setTestErrors((current) => ({ ...current, model: '' }))
                          }}
                          disabled={testing || loading}
                        >
                          Use a free model
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <select
                      id="pool-test-model-preset"
                      value={
                        testFormFreeModels.includes(testForm.model)
                          ? testForm.model
                          : testFormFreeModels[0]
                      }
                      onChange={(event) => {
                        const value = event.target.value
                        setTestForm((current) =>
                          value === '__custom__'
                            ? { ...current, model: '', customModel: true }
                            : { ...current, model: value, customModel: false },
                        )
                        setTestErrors((current) => ({ ...current, model: '' }))
                      }}
                      disabled={testing || loading}
                      aria-invalid={Boolean(testErrors.model)}
                    >
                      {testFormFreeModels.map((modelId) => (
                        <option key={modelId} value={modelId}>
                          {modelId}
                        </option>
                      ))}
                      <option value="__custom__">Custom model id (enter manually)...</option>
                    </select>
                  )}
                  <p className="hint">
                    Free models are listed by default. Choose custom to enter another model id by
                    hand.
                  </p>
                  {testErrors.model ? (
                    <p className="field-error">{testErrors.model}</p>
                  ) : null}
                </div>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="pool-test-credential">Update saved credential (optional)</label>
                  <select
                    id="pool-test-credential"
                    value={testForm.credentialId}
                    onChange={(event) =>
                      setTestForm((current) => ({
                        ...current,
                        credentialId: event.target.value,
                      }))
                    }
                    disabled={testing || loading || testCredentials.length === 0}
                  >
                    <option value="">Do not update a credential</option>
                    {testCredentials.map((credential) => (
                      <option key={credential.id} value={credential.id}>
                        Slot {credential.slot} · {credential.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="pool-test-model-entry">Update model entry (optional)</label>
                  <select
                    id="pool-test-model-entry"
                    value={testForm.modelEntryId}
                    onChange={(event) =>
                      setTestForm((current) => ({
                        ...current,
                        modelEntryId: event.target.value,
                      }))
                    }
                    disabled={testing || loading || testModels.length === 0}
                  >
                    <option value="">Do not update a model entry</option>
                    {testModels.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.displayName} ({model.modelId})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="pool-test-key">
                  {testProvider ? `${testProvider.label} API key` : 'Provider API key'}
                </label>
                <input
                  id="pool-test-key"
                  type="password"
                  name="pool-test-api-key"
                  value={testForm.apiKey}
                  onChange={(event) => {
                    setTestForm((current) => ({ ...current, apiKey: event.target.value }))
                    setTestErrors((current) => ({ ...current, apiKey: '' }))
                  }}
                  placeholder={
                    testProvider ? `Paste ${testProvider.keyHint} key` : 'Paste provider API key'
                  }
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={testing || loading}
                  aria-invalid={Boolean(testErrors.apiKey)}
                />
                {testErrors.apiKey ? (
                  <p className="field-error">{testErrors.apiKey}</p>
                ) : null}
              </div>
              <div className="form-actions">
                <button
                  type="submit"
                  className="button secondary"
                  disabled={testing || loading || !testForm.provider}
                >
                  {testing ? 'Testing...' : 'Test connection'}
                </button>
              </div>
            </form>
            {testResult ? (
              <Notice
                tone={testResult.ok ? 'success' : testResult.temporary ? 'warning' : 'danger'}
                title={
                  testResult.ok
                    ? 'Connection check passed'
                    : testResult.temporary
                      ? 'Temporary provider failure'
                      : 'Configuration problem'
                }
              >
                <p>{testResult.message}</p>
                <p className="muted small">
                  Code: <code>{testResult.code}</code>
                  {testResult.provider ? (
                    <>
                      {' '}
                      · Provider: {providerLabel(providers, testResult.provider)}
                    </>
                  ) : null}
                  {testResult.model ? (
                    <>
                      {' '}
                      · Model: <code>{testResult.model}</code>
                    </>
                  ) : null}
                </p>
              </Notice>
            ) : null}
          </div>

          <div className="card">
            <div className="card-heading">
              <h3 className="card-title">Project key status</h3>
              <span className="muted small">
                {status.projects.length} registered project
                {status.projects.length === 1 ? '' : 's'}
              </span>
            </div>
            {status.projects.length === 0 ? (
              <p className="hint">
                Provider credentials are stored as Actions secrets in the hub repository. Register
                a project to use them for tasks.
              </p>
            ) : (
              <div className="project-list">
                {status.projects.map((project) => (
                  <article key={project.projectId} className="card">
                    <div className="project-card-header">
                      <div>
                        <strong>{project.projectName}</strong>
                        <div className="muted small">
                          {project.repositoryUrl.replace(/^https:\/\/github\.com\//, '')}
                        </div>
                      </div>
                    </div>
                    {project.error ? (
                      <p className="field-error">{project.error.message}</p>
                    ) : project.credentials.length === 0 ? (
                      <p className="hint">No provider credentials saved yet.</p>
                    ) : (
                      <ul>
                        {project.credentials.map((entry) => {
                          const credential = credentials.find(
                            (candidate) => candidate.id === entry.credentialId,
                          )
                          return (
                            <li key={entry.credentialId}>
                              {credential
                                ? `${providerLabel(providers, credential.provider)} ${credential.label} (slot ${credential.slot})`
                                : entry.credentialId}{' '}
                              · <code>{entry.secretName}</code> ·{' '}
                              {entry.error
                                ? entry.error.message
                                : entry.configured
                                  ? 'secret configured'
                                  : 'key not saved'}
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </article>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}
    </section>
  )
}
