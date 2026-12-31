import type { ModelPoolState } from '../../hooks/useModelPool'
import { providerLabel } from './shared'

export function ProjectKeyStatusSection({ pool }: { pool: ModelPoolState }) {
  const { status, providers, credentials } = pool
  if (!status) return null

  return (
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
  )
}
