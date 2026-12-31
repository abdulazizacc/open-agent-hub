import { Link } from 'react-router-dom'
import { formatDateTime, formatTime } from '../../lib/format'
import { STATUS_META } from '../../lib/status'
import { agentProvider } from '../../providers/AgentProvider'
import type { ExecutionRunSummary, Task } from '../../types'
import { ExpandableText } from '../ExpandableText'
import { ExternalLinkIcon } from '../Icons'
import { Notice } from '../StateViews'
import { StatusBadge } from '../StatusBadge'
import { ResultStats } from './ResultStats'
import { TaskDetailsPanel } from './TaskDetailsPanel'
import { TaskProgress } from './TaskProgress'
import { externalLabel, isActiveTask } from './utils'

export function AgentTaskCard({
  task,
  run,
  summary,
  starting,
  startError,
  onStart,
}: {
  task: Task
  run?: ExecutionRunSummary | null
  summary?: string
  starting: boolean
  startError: string | null
  onStart: (taskId: string) => void
}) {
  const meta = STATUS_META[task.status]
  const active = isActiveTask(task)
  const latestLog = task.logs.length > 0 ? task.logs[task.logs.length - 1] : null
  const pullRequest = task.pullRequest ?? run?.pullRequest
  const progressLabel = `Task progress: ${meta.label}`
  const stateTitle =
    task.status === 'queued'
      ? startError
        ? 'Run could not start'
        : starting
          ? 'Starting request…'
          : 'Request queued'
      : task.status === 'running'
        ? 'Agent is working'
        : task.status === 'needs_approval'
          ? 'Approval needed'
          : meta.label

  return (
    <article
      className={`message message-agent task-message task-status-${task.status}`}
      aria-label={`Agent response: ${meta.label}`}
    >
      <span className="message-avatar agent-avatar" aria-hidden="true">
        OA
      </span>
      <div className="message-body">
        <div className="message-meta">
          <span className="message-author">{agentProvider.label}</span>
          <span aria-hidden="true">·</span>
          <time dateTime={task.updatedAt}>{formatDateTime(task.updatedAt)}</time>
        </div>
        <div className="message-bubble agent-bubble conversation-task-bubble">
          <div className="task-card-heading">
            <div className="task-state-title-row">
              {task.status === 'running' ? (
                <span className="spinner small-spinner" aria-hidden="true" />
              ) : null}
              <h2 className="agent-state-title">{stateTitle}</h2>
            </div>
            <StatusBadge status={task.status} />
          </div>

          {summary ? <ExpandableText text={summary} className="message-text task-agent-summary" /> : null}

          {task.status === 'queued' ? (
            <div className="agent-state task-state-copy">
              {startError ? (
                <Notice tone="danger" title="Could not start the request">
                  <ExpandableText text={startError} previewLength={160} />
                </Notice>
              ) : null}
              <p className="muted">
                {starting
                  ? 'Sending the request to the execution provider…'
                  : 'This request is queued. It starts automatically when an execution provider is available.'}
              </p>
              <button
                type="button"
                className="button secondary small"
                onClick={() => onStart(task.id)}
                disabled={starting}
              >
                {starting
                  ? 'Starting…'
                  : startError
                    ? 'Try starting again'
                    : 'Start request'}
              </button>
            </div>
          ) : null}

          {task.status === 'running' ? (
            <div className="agent-state task-state-copy">
              <p className="muted">
                The agent is working on a branch. Progress and results update here automatically.
              </p>
              {latestLog ? (
                <div className={`update-item update-${latestLog.level} task-latest-update`}>
                  <span className="update-dot" aria-hidden="true" />
                  <div className="update-content">
                    <div className="update-meta">
                      <time dateTime={latestLog.at}>{formatTime(latestLog.at)}</time>
                      <span className="update-level">{latestLog.level}</span>
                    </div>
                    <p className="update-message">{latestLog.message}</p>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {task.status === 'needs_approval' ? (
            <Notice tone="warning" title="Waiting for approval">
              <p>
                {task.approvalNote ??
                  'Checks passed. Review the changes before a pull request is opened.'}
              </p>
              <div>
                <Link className="button secondary small" to={`/tasks/${task.id}`}>
                  Open task
                </Link>
              </div>
            </Notice>
          ) : null}
          {task.status === 'failed' ? (
            <>
              <Notice tone="danger" title="Run error">
                <ExpandableText text={task.errorMessage || meta.description} previewLength={160} />
              </Notice>
              <ResultStats task={task} />
            </>
          ) : null}

          {task.status === 'cancelled' ? (
            <p className="muted">
              This task was cancelled. Saved logs and details remain available below.
            </p>
          ) : null}

          {task.status === 'pr_ready' || task.status === 'completed' ? (
            <div className="agent-state result-block task-result-block">
              <p className="muted">{meta.description}</p>
              {pullRequest ? (
                <div className="pr-block">
                  <p className="task-pr-title">
                    {pullRequest.title ?? 'Pull request'}
                    {pullRequest.number ? ` #${pullRequest.number}` : ''}
                  </p>
                  <a
                    className="button primary"
                    href={pullRequest.url}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    Open pull request
                    {pullRequest.number ? ` #${pullRequest.number}` : ''}
                    <ExternalLinkIcon width={16} height={16} />
                  </a>
                  <span className="muted small">{externalLabel(pullRequest.url)}</span>
                </div>
              ) : (
                <p className="muted">No pull request link was reported for this task.</p>
              )}
              <ResultStats task={task} />
            </div>
          ) : null}

          {active ? (
            <section className="response-section" aria-label="Task progress">
              <div className="response-section-heading">
                <h3 className="response-section-title">Progress</h3>
                <span className="muted small">Updated {formatDateTime(task.updatedAt)}</span>
              </div>
              <TaskProgress task={task} ariaLabel={progressLabel} />
            </section>
          ) : null}

          <TaskDetailsPanel
            task={task}
            run={run}
            showProgress={!active}
          />

          <div className="task-card-links">
            <Link className="text-link inline-link" to={`/tasks/${task.id}`}>
              Open task page
            </Link>
          </div>
        </div>
      </div>
    </article>
  )
}
