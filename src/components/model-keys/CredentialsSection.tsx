import type { ModelPoolState } from '../../hooks/useModelPool'
import { Notice } from '../StateViews'
import { providerLabel, ValidationBadge } from './shared'

export function CredentialsSection({ pool }: { pool: ModelPoolState }) {
  const {
    providers,
    credentials,
    credentialForm,
    setCredentialForm,
    credentialErrors,
    setCredentialErrors,
    savingCredential,
    credentialResults,
    loading,
    savingModel,
    savingRouting,
    testing,
    selectedCredentialProvider,
    loadStatus,
    handleCredentialSubmit,
  } = pool

  return (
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
  )
}
