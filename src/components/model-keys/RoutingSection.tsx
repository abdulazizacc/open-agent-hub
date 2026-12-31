import type { ModelPoolState } from '../../hooks/useModelPool'

export function RoutingSection({ pool }: { pool: ModelPoolState }) {
  const {
    routingForm,
    setRoutingForm,
    routingErrors,
    setRoutingErrors,
    savingRouting,
    loading,
    handleRoutingSubmit,
  } = pool

  return (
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
              Every eligible model may be tried. The 140-minute watchdog is divided across
              remaining models, and unused time carries forward.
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
  )
}
