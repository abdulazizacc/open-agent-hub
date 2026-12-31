import type { ModelPoolState } from '../../hooks/useModelPool'
import { ModelRow } from './ModelRow'
import { CAPABILITY_TAGS, modelIdHint } from './shared'

export function ModelsSection({ pool }: { pool: ModelPoolState }) {
  const {
    models,
    enabledModels,
    providers,
    credentials,
    modelBusy,
    loading,
    handleUpdateModel,
    handleDeleteModel,
    modelForm,
    updateModelForm,
    modelFormCredentials,
    modelErrors,
    savingModel,
    modelFormProvider,
    liveModelsForForm,
    discoverKey,
    setDiscoverKey,
    discoveringModels,
    handleDiscoverModels,
    discoverMessage,
    toggleModelTag,
    handleModelSubmit,
  } = pool

  return (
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
            <label htmlFor="pool-model-id">Model</label>
            <input
              id="pool-model-id"
              type="text"
              list="pool-model-options"
              value={modelForm.modelId}
              onChange={(event) => updateModelForm('modelId', event.target.value)}
              placeholder={modelIdHint(modelFormProvider)}
              autoComplete="off"
              spellCheck={false}
              disabled={savingModel || loading}
              aria-invalid={Boolean(modelErrors.modelId)}
            />
            <datalist id="pool-model-options">
              {liveModelsForForm.map((entry) => (
                <option key={entry.modelId} value={entry.modelId}>
                  {entry.label}
                </option>
              ))}
            </datalist>
            <p className="hint">
              Use Fetch live models to load models from the current catalog, or enter a
              free-tier provider model id by hand. Saving a provider key also imports live
              models automatically, including free-tier providers whose catalogs do not
              publish pricing.
            </p>
            <div className="button-row" style={{ marginTop: '0.35rem' }}>
              {!modelFormProvider?.supportsPublicCatalog ? (
                <input
                  type="password"
                  value={discoverKey}
                  onChange={(event) => setDiscoverKey(event.target.value)}
                  placeholder={`${modelFormProvider?.label ?? 'Provider'} key to fetch live models`}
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
            {liveModelsForForm.length > 0 ? (
              <p className="hint" style={{ marginTop: '0.25rem' }}>
                {liveModelsForForm.length} live model
                {liveModelsForForm.length === 1 ? '' : 's'} loaded for{' '}
                {modelFormProvider?.label ?? modelForm.provider}. Start typing the model
                field to pick one.
              </p>
            ) : null}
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
              placeholder="Optional display name"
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
  )
}
