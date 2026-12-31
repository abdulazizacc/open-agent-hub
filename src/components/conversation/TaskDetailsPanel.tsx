import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDuration, formatTime } from '../../lib/format'
import { STATUS_META } from '../../lib/status'
import type { ExecutionRunSummary, Task } from '../../types'
import { ChevronDownIcon, ExternalLinkIcon } from '../Icons'
import { TaskProgress } from './TaskProgress'
import { externalLabel } from './utils'

export function TaskDetailsPanel({
  task,
  run,
  showProgress = false,
}: {
  task: Task
  run?: ExecutionRunSummary | null
  showProgress?: boolean
}) {
  const [open, setOpen] = useState(false)
  const runUrl = task.runUrl ?? run?.runUrl ?? undefined
  const pullRequest = task.pullRequest ?? run?.pullRequest
  const progressLabel = `Task progress: ${STATUS_META[task.status].label}`

  return (
    <details
      className="details-panel conversation-details"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="details-summary">
        <span className="details-summary-copy">
          <span className="details-title">
            {showProgress ? 'Progress and run details' : 'Run details'}
          </span>
          <span className="muted">
            {task.logs.length} {task.logs.length === 1 ? 'log' : 'logs'} ·{' '}
            {task.tests.length} {task.tests.length === 1 ? 'test' : 'tests'} ·{' '}
            {task.changedFiles.length} {task.changedFiles.length === 1 ? 'file' : 'files'}
          </span>
        </span>
        <ChevronDownIcon className="details-chevron" width={18} height={18} />
      </summary>
      <div className="details-content">
        {showProgress ? (
          <section className="details-subsection" aria-label="Task progress">
            <h3 className="details-subsection-title">Progress</h3>
            <TaskProgress task={task} ariaLabel={progressLabel} />
          </section>
        ) : null}

        <section className="details-subsection" aria-label="Run information">
          <h3 className="details-subsection-title">Run information</h3>
          <dl className="meta-list">
            <div>
              <dt>Branch</dt>
              <dd>
                <code>{task.branchName}</code>
              </dd>
            </div>
            {runUrl ? (
              <div>
                <dt>GitHub Actions run</dt>
                <dd>
                  <a
                    className="text-link inline-link"
                    href={runUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    Open GitHub Actions run
                    <ExternalLinkIcon width={14} height={14} />
                  </a>
                </dd>
              </div>
            ) : null}
            {pullRequest ? (
              <div>
                <dt>Pull request</dt>
                <dd>
                  <a
                    className="text-link"
                    href={pullRequest.url}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {externalLabel(pullRequest.url)}
                  </a>
                </dd>
              </div>
            ) : null}
            <div>
              <dt>Task page</dt>
              <dd>
                <Link className="text-link inline-link" to={`/tasks/${task.id}`}>
                  Open task details
                </Link>
              </dd>
            </div>
          </dl>
        </section>
        <section className="details-subsection" aria-label="Run logs">
          <div className="response-section-heading">
            <h3 className="details-subsection-title">Logs</h3>
            <span className="muted small">{task.logs.length}</span>
          </div>
          {task.logs.length === 0 ? (
            <p className="muted small">No logs reported yet.</p>
          ) : (
            <ol className="log-list" role="log">
              {task.logs.map((log) => (
                <li key={log.id} className={`log-entry log-${log.level}`}>
                  <span className="log-meta">
                    <time dateTime={log.at}>{formatTime(log.at)}</time>
                    <span className="log-level">{log.level}</span>
                  </span>
                  <span className="log-message">{log.message}</span>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="details-subsection" aria-label="Test results">
          <div className="response-section-heading">
            <h3 className="details-subsection-title">Tests</h3>
            <span className="muted small">{task.tests.length}</span>
          </div>
          {task.tests.length === 0 ? (
            <p className="muted small">No test results reported yet.</p>
          ) : (
            <ul className="test-list">
              {task.tests.map((test) => (
                <li key={test.id} className="test-row">
                  <span className={`test-outcome outcome-${test.outcome}`}>
                    {test.outcome}
                  </span>
                  <span className="test-name">
                    {test.name}
                    {test.details ? (
                      <span className="test-details">{test.details}</span>
                    ) : null}
                  </span>
                  <span className="test-duration">{formatDuration(test.durationMs)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="details-subsection" aria-label="Changed files">
          <div className="response-section-heading">
            <h3 className="details-subsection-title">Changed files</h3>
            <span className="muted small">{task.changedFiles.length}</span>
          </div>
          {task.changedFiles.length === 0 ? (
            <p className="muted small">No changed files reported yet.</p>
          ) : (
            <ul className="file-list">
              {task.changedFiles.map((file, index) => (
                <li key={`${file.path}-${index}`} className="file-row">
                  <code className="file-path">{file.path}</code>
                  <span className="file-meta">
                    <span className={`file-change change-${file.change}`}>
                      {file.change}
                    </span>
                    {file.additions !== undefined || file.deletions !== undefined ? (
                      <span className="file-stats">
                        +{file.additions ?? 0} / -{file.deletions ?? 0}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </details>
  )
}
