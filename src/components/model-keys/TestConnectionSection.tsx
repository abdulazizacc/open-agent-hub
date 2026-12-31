import type { ModelPoolState } from '../../hooks/useModelPool'
import { Notice } from '../StateViews'
import { modelIdHint, providerLabel } from './shared'

export function TestConnectionSection({ pool }: { pool: ModelPoolState }) {
  const {
    providers,
    credentials,
    testForm,
    setTestForm,
    testErrors,
    setTestErrors,
    testResult,
    setTestResult,
    testing,
    loading,
    testProvider,
    testCredentials,
    testModels,
    testModelOptions,
    handleTestSubmit,
  } = pool

  return (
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
                const matchingCredentials = credentials.filter(
                  (credential) => credential.provider === value,
                )
                setTestForm((current) => ({
                  ...current,
                  provider: value,
                  model: '',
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
            <label htmlFor="pool-test-model">Model</label>
            <input
              id="pool-test-model"
              type="text"
              list="pool-test-model-options"
              value={testForm.model}
              onChange={(event) => {
                setTestForm((current) => ({
                  ...current,
                  model: event.target.value,
                }))
                setTestErrors((current) => ({ ...current, model: '' }))
              }}
              placeholder={modelIdHint(testProvider)}
              autoComplete="off"
              spellCheck={false}
              disabled={testing || loading}
              aria-invalid={Boolean(testErrors.model)}
            />
            <datalist id="pool-test-model-options">
              {testModelOptions.map((modelId) => (
                <option key={modelId} value={modelId} />
              ))}
            </datalist>
            <p className="hint">
              Enter a provider model id. Configured pool models and live-fetched models
              appear as suggestions.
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
  )
}
