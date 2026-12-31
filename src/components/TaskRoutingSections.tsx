import { formatDateTime } from '../lib/format'
import type { Task } from '../types'

function reasonLabel(reason: string): string {
  const labels: Record<string, string> = {
    rate_limit: 'Provider rate limit',
    transient: 'Temporary provider error',
    timeout: 'Attempt timed out',
    model_unavailable: 'Model unavailable',
    missing_key: 'Provider key missing',
    authentication: 'Provider rejected the API key',
    user_input: 'Prompt or input rejected',
    agent_error: 'Agent failed',
    provider_error: 'Unknown provider failure',
    completed: 'Completed',
  }
  return labels[reason] ?? reason.replace(/_/g, ' ')
}

export function TaskModelRouting({ task }: { task: Task }) {
  const routing = task.modelRouting
  if (!routing || routing.attempts.length === 0) return null
  const allFailed =
    routing.selectedModel === null &&
    routing.attempts.some((attempt) => attempt.outcome === 'failed')
  return (
    <section className="details-subsection" aria-labelledby="routing-heading">
      <div className="response-section-heading">
        <h3 id="routing-heading" className="details-subsection-title">
          Model routing
        </h3>
        <span className="muted small">
          {routing.attempts.length}{' '}
          {routing.attempts.length === 1 ? 'attempt' : 'attempts'}
        </span>
      </div>
      {routing.selectedModel ? (
        <p className="muted">
          Selected model: <code>{routing.selectedModel}</code>
        </p>
      ) : allFailed ? (
        <p className="muted">
          No model completed this task. Every eligible model attempt failed; see the attempts
          below and the run error for details.
        </p>
      ) : (
        <p className="muted">
          Waiting for a model to complete. Planned models are attempted in order until one
          succeeds.
        </p>
      )}
      <ol className="routing-attempt-list">
        {routing.attempts.map((attempt, index) => (
          <li key={`${attempt.modelId}-${index}`} className="routing-attempt">
            <code>{attempt.modelId}</code>
            <span className="badge">{attempt.provider}</span>
            <span className={`routing-outcome routing-outcome-${attempt.outcome}`}>
              {attempt.outcome}
            </span>
            {attempt.reason ? (
              <span className="muted small">{reasonLabel(attempt.reason)}</span>
            ) : null}
            {attempt.detail ? <span className="muted small">{attempt.detail}</span> : null}
          </li>
        ))}
      </ol>
    </section>
  )
}

export function TaskCatalogPreflight({ task }: { task: Task }) {
  const snapshot = task.catalogPreflight
  if (!snapshot) return null
  const skipped =
    task.modelRouting?.attempts.filter((entry) => entry.reason === 'model_not_in_catalog') ?? []
  return (
    <section className="details-subsection" aria-labelledby="catalog-heading">
      <h3 id="catalog-heading" className="details-subsection-title">
        Catalog preflight
      </h3>
      <p className="muted small">
        Checked {formatDateTime(snapshot.createdAt)}.{' '}
        {snapshot.results.filter((entry) => entry.status === 'ok' && entry.complete).length}{' '}
        authoritative catalog(s) confirmed.
      </p>
      {skipped.length > 0 ? (
        <p className="muted">Skipped: {skipped.map((entry) => entry.modelId).join(', ')}</p>
      ) : (
        <p className="muted">No models were skipped by catalog evidence.</p>
      )}
    </section>
  )
}
