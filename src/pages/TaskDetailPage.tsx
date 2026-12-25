import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ExpandableText } from '../components/ExpandableText'
import { ChevronDownIcon, ExternalLinkIcon } from '../components/Icons'
import { EmptyState, Notice } from '../components/StateViews'
import { StatusBadge } from '../components/StatusBadge'
import { TaskComposer } from '../components/TaskComposer'
import { formatDateTime, formatDuration, formatTime } from '../lib/format'
import {
  PROGRESS_STEPS,
  STATUS_META,
  isCancellable,
} from '../lib/status'
import { taskTitle } from '../lib/task'
import { agentProvider } from '../providers/AgentProvider'
import { useGitHubActionsConfigured } from '../providers/githubActions'
import { useTaskStore } from '../store/TaskStore'
import type { Task, TaskStatus } from '../types'

type ConfirmAction = 'cancel' | 'delete' | null
type PendingAction = 'start' | 'cancel' | 'delete' | null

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

function TaskModelRouting({ task }: { task: Task }) {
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

function TaskCatalogPreflight({ task }: { task: Task }) {
  const snapshot = task.catalogPreflight
  if (!snapshot) return null
  const skipped = task.modelRouting?.attempts.filter((entry) => entry.reason === 'model_not_in_catalog') ?? []
  return (
    <section className="details-subsection" aria-labelledby="catalog-heading">
      <h3 id="catalog-heading" className="details-subsection-title">Catalog preflight</h3>
      <p className="muted small">Checked {formatDateTime(snapshot.createdAt)}. {snapshot.results.filter((entry) => entry.status === 'ok' && entry.complete).length} authoritative catalog(s) confirmed.</p>
      {skipped.length > 0 ? <p className="muted">Skipped: {skipped.map((entry) => entry.modelId).join(', ')}</p> : <p className="muted">No models were skipped by catalog evidence.</p>}
    </section>
  )
}

function TaskProgress({ task }: { task: Task }) {
  const steps: readonly TaskStatus[] =
    task.status === 'failed'
      ? ['queued', 'running', 'failed']
      : task.status === 'cancelled'
        ? ['queued', 'cancelled']
        : PROGRESS_STEPS
  const currentIndex = steps.indexOf(task.status)

  return (
    <ol className="timeline">
      {steps.map((status, index) => {
        const meta = STATUS_META[status]
        const state = index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming'

        return (
          <li
            key={status}
            className={`timeline-step timeline-${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span className="timeline-marker" aria-hidden="true">
              {state === 'done' ? '✓' : index + 1}
            </span>
            <span className="timeline-copy">
              <span className="timeline-label">{meta.label}</span>
              <span className="timeline-description">{meta.description}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export default function TaskDetailPage() {
  const { taskId = '' } = useParams()
  const navigate = useNavigate()
  const { tasks, projects, startTask, refreshTaskRun, cancelTask, deleteTask } = useTaskStore()
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null)
  const [pendingAction, setPendingAction] = useState<PendingAction>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const autoStartedTask = useRef<string | null>(null)
  const startInFlight = useRef(false)
  const providerConfigured = useGitHubActionsConfigured()

  const task = tasks.find((item) => item.id === taskId)
  const project = task
    ? projects.find((item) => item.id === task.projectId)
    : undefined
  const taskStatus = task?.status
  const runningTaskId = taskStatus === 'running' ? task?.id ?? '' : ''

  useEffect(() => {
    if (!taskId || taskStatus !== 'queued' || !providerConfigured) return
    if (autoStartedTask.current === taskId) return
    autoStartedTask.current = taskId
    if (startInFlight.current) return
    startInFlight.current = true
    let cancelled = false
    setPendingAction((current) => current ?? 'start')
    setActionError(null)
    startTask(taskId)
      .catch((caught: unknown) => {
        if (!cancelled) {
          setActionError(
            caught instanceof Error ? caught.message : 'The run could not be started.',
          )
        }
      })
      .finally(() => {
        startInFlight.current = false
        setPendingAction((current) => (current === 'start' ? null : current))
      })
    return () => {
      cancelled = true
    }
  }, [taskId, taskStatus, providerConfigured, startTask])

  useEffect(() => {
    if (!runningTaskId || !providerConfigured) return
    let cancelled = false
    const poll = () => {
      if (cancelled) return
      void refreshTaskRun(runningTaskId).catch(() => {})
    }
    poll()
    const timer = setInterval(poll, 3000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [runningTaskId, providerConfigured, refreshTaskRun])

  useEffect(() => {
    if (taskStatus === 'failed') setDetailsOpen(true)
  }, [taskStatus])

  if (!task) {
    return (
      <div className="page chat-page">
        <EmptyState
          title="Task not found"
          description="No task is selected, or this link points to a task that was deleted. Choose a conversation from the sidebar or start a new task."
          action={
            <Link className="button primary" to="/">
              Back to workspace
            </Link>
          }
        />
      </div>
    )
  }

  const meta = STATUS_META[task.status]
  const busy = pendingAction !== null
  const passedTests = task.tests.filter((test) => test.outcome === 'passed').length
  const failedTests = task.tests.filter((test) => test.outcome === 'failed').length
  const hasResult = task.status === 'pr_ready' || task.status === 'completed'

  async function handleStart() {
    if (!task || startInFlight.current) return
    startInFlight.current = true
    autoStartedTask.current = task.id
    setPendingAction('start')
    setActionError(null)
    try {
      await startTask(task.id)
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : 'The run could not be started.',
      )
    } finally {
      startInFlight.current = false
      setPendingAction((current) => (current === 'start' ? null : current))
    }
  }

  async function handleCancel() {
    if (!task) return
    setPendingAction('cancel')
    setActionError(null)
    try {
      await cancelTask(task.id)
      setConfirmAction(null)
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : 'The task could not be cancelled.',
      )
    } finally {
      setPendingAction(null)
    }
  }

  async function handleDelete() {
    if (!task) return
    setPendingAction('delete')
    setActionError(null)
    try {
      await deleteTask(task.id)
      setConfirmAction(null)
      navigate('/')
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : 'The task could not be deleted.',
      )
    } finally {
      setPendingAction(null)
    }
  }

  return (
    <div className="page chat-page task-page">
      <header className="chat-header">
        <Link className="back-link" to="/">
          ← Workspace
        </Link>
        <div className="title-row">
          <h1>{taskTitle(task)}</h1>
          <StatusBadge status={task.status} />
        </div>
        <p className="page-lede">
          {project?.name ?? 'Unknown project'} · {meta.description}
        </p>
      </header>

      {actionError ? (
        <Notice tone="danger" title="Action could not be completed">
          <p>{actionError}</p>
        </Notice>
      ) : null}

      <div className="conversation" aria-label="Task conversation">
        <article className="message message-user" aria-label="Your request">
          <span className="message-avatar" aria-hidden="true">
            You
          </span>
          <div className="message-body">
            <div className="message-meta">
              <span className="message-author">You</span>
              <time dateTime={task.createdAt}>{formatDateTime(task.createdAt)}</time>
            </div>
            <div className="message-bubble user-bubble">
              <ExpandableText text={task.prompt} className="prompt-text" />
            </div>
          </div>
        </article>

        <article className="message message-agent" aria-label="Agent response">
          <span className="message-avatar agent-avatar" aria-hidden="true">
            OA
          </span>
          <div className="message-body">
            <div className="message-meta">
              <span className="message-author">{agentProvider.label}</span>
              <span aria-hidden="true">·</span>
              <span>Updated {formatDateTime(task.updatedAt)}</span>
            </div>
            <div className="message-bubble agent-bubble">
              {task.status === 'failed' ? (
                <Notice tone="danger" title="Run failed">
                  <ExpandableText text={task.errorMessage || 'The run stopped before producing a pull request.'} previewLength={160} />
                </Notice>
              ) : null}

              {task.status === 'needs_approval' ? (
                <Notice tone="warning" title="Approval needed">
                  <p>
                    {task.approvalNote ??
                      'Checks passed. The execution provider is waiting for your approval before opening a pull request.'}
                  </p>
                </Notice>
              ) : null}

              {task.status === 'cancelled' ? (
                <Notice tone="info" title="Task cancelled">
                  <p>You cancelled this task. Saved logs and details remain available below.</p>
                </Notice>
              ) : null}

              {task.status === 'queued' ? (
                <div className="agent-state">
                  <h2 className="agent-state-title">
                    {!providerConfigured
                      ? 'Waiting for a runner'
                      : pendingAction === 'start'
                        ? 'Starting the GitHub Actions workflow…'
                        : 'Ready to run'}
                  </h2>
                  <p className="muted">
                    {!providerConfigured
                      ? 'This task is saved on your private server and has not been sent anywhere. Remote execution is not connected.'
                      : pendingAction === 'start'
                        ? 'This task is queued and ready to run on GitHub Actions.'
                        : 'This task is queued and ready to run on GitHub Actions.'}
                  </p>
                  {providerConfigured && pendingAction !== 'start' ? (
                    <button
                      type="button"
                      className="button primary"
                      onClick={() => void handleStart()}
                      disabled={busy}
                    >
                      Start run
                    </button>
                  ) : null}
                </div>
              ) : null}

              {task.status === 'running' ? (
                <div className="agent-state agent-running">
                  <span className="spinner small-spinner" aria-hidden="true" />
                  <div>
                    <h2 className="agent-state-title">Agent is working</h2>
                    <p className="muted">
                      The GitHub Actions workflow is running. Logs, test results, changed files,
                      and any pull request appear here as the runner reports them.
                    </p>
                  </div>
                </div>
              ) : null}

              {hasResult ? (
                <div className="agent-state result-block">
                  <h2 className="agent-state-title">
                    {task.status === 'pr_ready' ? 'Pull request ready' : 'Task completed'}
                  </h2>
                  <p className="muted">{meta.description}</p>
                  {task.pullRequest ? (
                    <div className="pr-block">
                      <p>
                        {task.pullRequest.title ?? 'Pull request'}
                        {task.pullRequest.number ? ` #${task.pullRequest.number}` : ''}
                      </p>
                      <a
                        className="button primary"
                        href={task.pullRequest.url}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        Open pull request
                        {task.pullRequest.number ? ` #${task.pullRequest.number}` : ''}
                      </a>
                    </div>
                  ) : (
                    <p className="muted">No pull request link was reported for this task.</p>
                  )}
                  <div className="result-stats" aria-label="Result summary">
                    <span className="stat-chip">
                      {task.changedFiles.length}{' '}
                      {task.changedFiles.length === 1 ? 'file' : 'files'} changed
                    </span>
                    <span className="stat-chip">
                      {task.tests.length === 0
                        ? 'No test results reported'
                        : `${passedTests} of ${task.tests.length} tests passed`}
                    </span>
                    {failedTests > 0 ? (
                      <span className="stat-chip stat-chip-danger">
                        {failedTests} {failedTests === 1 ? 'test' : 'tests'} failed
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <section className="response-section" aria-labelledby="progress-heading">
                <div className="response-section-heading">
                  <h2 id="progress-heading" className="response-section-title">
                    Progress
                  </h2>
                </div>
                <TaskProgress task={task} />
              </section>

              <section className="response-section" aria-labelledby="updates-heading">
                <div className="response-section-heading">
                  <h2 id="updates-heading" className="response-section-title">
                    Agent updates
                  </h2>
                  <span className="muted small">
                    {task.runUrl ? (
                      <a
                        className="text-link inline-link"
                        href={task.runUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        Open GitHub Actions run
                        <ExternalLinkIcon width={14} height={14} />
                      </a>
                    ) : (
                      `${task.logs.length} ${task.logs.length === 1 ? 'update' : 'updates'}`
                    )}
                  </span>
                </div>
                {task.logs.length === 0 ? (
                  <p className="muted">
                    No agent updates yet. Updates appear here when the run starts and reports
                    progress.
                  </p>
                ) : (
                  <ol className="update-list" role="log">
                    {task.logs.map((log) => (
                      <li key={log.id} className={`update-item update-${log.level}`}>
                        <span className="update-dot" aria-hidden="true" />
                        <div className="update-content">
                          <div className="update-meta">
                            <time dateTime={log.at}>{formatTime(log.at)}</time>
                            <span className="update-level">{log.level}</span>
                          </div>
                          <p className="update-message">{log.message}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              <div className="agent-actions">
                {confirmAction === 'cancel' ? (
                  <div
                    className="inline-confirm"
                    role="alertdialog"
                    aria-label="Confirm cancelling the task"
                  >
                    <p>Cancel this task? This cannot be undone.</p>
                    <div className="button-row">
                      <button
                        type="button"
                        className="button danger"
                        onClick={() => void handleCancel()}
                        disabled={busy}
                      >
                        {pendingAction === 'cancel' ? 'Cancelling…' : 'Yes, cancel task'}
                      </button>
                      <button
                        type="button"
                        className="button secondary"
                        onClick={() => setConfirmAction(null)}
                        disabled={busy}
                      >
                        Keep task
                      </button>
                    </div>
                  </div>
                ) : isCancellable(task.status) ? (
                  <button
                    type="button"
                    className="button danger"
                    onClick={() => {
                      setActionError(null)
                      setConfirmAction('cancel')
                    }}
                    disabled={busy}
                  >
                    Cancel task
                  </button>
                ) : null}

                {confirmAction === 'delete' ? (
                  <div
                    className="inline-confirm"
                    role="alertdialog"
                    aria-label="Confirm deleting the task"
                  >
                    <p>Delete this task from the hub? This cannot be undone.</p>
                    <div className="button-row">
                      <button
                        type="button"
                        className="button danger"
                        onClick={() => void handleDelete()}
                        disabled={busy}
                      >
                        {pendingAction === 'delete' ? 'Deleting…' : 'Delete task'}
                      </button>
                      <button
                        type="button"
                        className="button secondary"
                        onClick={() => setConfirmAction(null)}
                        disabled={busy}
                      >
                        Keep task
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="button ghost danger-text"
                    onClick={() => {
                      setActionError(null)
                      setConfirmAction('delete')
                    }}
                    disabled={busy}
                  >
                    Delete task
                  </button>
                )}
              </div>
            </div>
          </div>
        </article>
      </div>

      <details
        className="details-panel card"
        open={detailsOpen}
        onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
      >
        <summary className="details-summary">
          <span className="details-summary-copy">
            <span className="details-title">Run details</span>
            <span className="muted small">
              Logs, changed files, tests, routing, branch info and GitHub links
            </span>
          </span>
          <ChevronDownIcon className="details-chevron" />
        </summary>
        <div className="details-content">
          <section className="details-subsection" aria-labelledby="summary-heading">
            <h3 id="summary-heading" className="details-subsection-title">
              Summary
            </h3>
            <dl className="meta-grid">
              <div>
                <dt>Project</dt>
                <dd>{project?.name ?? 'Unknown project'}</dd>
              </div>
              <div>
                <dt>Branch</dt>
                <dd>
                  <code>{task.branchName}</code>
                </dd>
              </div>
              <div>
                <dt>Created</dt>
                <dd>{formatDateTime(task.createdAt)}</dd>
              </div>
              <div>
                <dt>Updated</dt>
                <dd>{formatDateTime(task.updatedAt)}</dd>
              </div>
              <div>
                <dt>Default branch</dt>
                <dd>
                  <code>{project?.defaultBranch ?? 'main'}</code>
                </dd>
              </div>
              <div>
                <dt>Pull request</dt>
                <dd>{task.pullRequest ? 'Opened' : 'Not created'}</dd>
              </div>
            </dl>
            {task.runUrl ? (
              <p className="card-footnote">
                <a
                  className="text-link inline-link"
                  href={task.runUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Open GitHub Actions run
                  <ExternalLinkIcon width={14} height={14} />
                </a>
              </p>
            ) : (
              <p className="muted small">No GitHub run link reported yet.</p>
            )}
          </section>

          <TaskModelRouting task={task} />
          <TaskCatalogPreflight task={task} />

          <section className="details-subsection" aria-labelledby="logs-heading">
            <div className="response-section-heading">
              <h3 id="logs-heading" className="details-subsection-title">
                Run logs
              </h3>
              <span className="muted small">
                {task.logs.length} {task.logs.length === 1 ? 'entry' : 'entries'}
              </span>
            </div>
            {task.logs.length === 0 ? (
              <p className="muted">No logs yet. Logs appear here when a run starts.</p>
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

          <section className="details-subsection" aria-labelledby="tests-heading">
            <div className="response-section-heading">
              <h3 id="tests-heading" className="details-subsection-title">
                Test results
              </h3>
              <span className="muted small">
                {task.tests.length} {task.tests.length === 1 ? 'test' : 'tests'}
              </span>
            </div>
            {task.tests.length === 0 ? (
              <p className="muted">
                No test results yet. The project&apos;s configured checks run inside the remote
                runner.
              </p>
            ) : (
              <ul className="test-list">
                {task.tests.map((test) => (
                  <li key={test.id} className="test-row">
                    <span className={`test-outcome outcome-${test.outcome}`}>{test.outcome}</span>
                    <span className="test-name">
                      {test.name}
                      {test.details ? <span className="test-details">{test.details}</span> : null}
                    </span>
                    <span className="test-duration">{formatDuration(test.durationMs)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="details-subsection" aria-labelledby="files-heading">
            <div className="response-section-heading">
              <h3 id="files-heading" className="details-subsection-title">
                Changed files
              </h3>
              <span className="muted small">
                {task.changedFiles.length} {task.changedFiles.length === 1 ? 'file' : 'files'}
              </span>
            </div>
            {task.changedFiles.length === 0 ? (
              <p className="muted">No changed files reported yet.</p>
            ) : (
              <ul className="file-list">
                {task.changedFiles.map((file) => (
                  <li key={file.path} className="file-row">
                    <code className="file-path">{file.path}</code>
                    <span className="file-meta">
                      <span className={`file-change change-${file.change}`}>{file.change}</span>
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

          <section className="details-subsection" aria-labelledby="pull-request-heading">
            <h3 id="pull-request-heading" className="details-subsection-title">
              Pull request
            </h3>
            {task.pullRequest ? (
              <div className="pr-block">
                <p>{task.pullRequest.title ?? 'Pull request'}</p>
                <a
                  className="button primary"
                  href={task.pullRequest.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Open pull request
                  {task.pullRequest.number ? ` #${task.pullRequest.number}` : ''}
                </a>
              </div>
            ) : (
              <p className="muted">
                No pull request yet. One is opened only after checks pass and you approve.
              </p>
            )}
          </section>
        </div>
      </details>

      <div className="composer-dock">
        <TaskComposer
          variant="docked"
          defaultProjectId={task.projectId}
          placeholder="Start another task…"
        />
      </div>
    </div>
  )
}
