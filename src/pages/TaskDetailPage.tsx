import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { EmptyState, Notice } from '../components/StateViews'
import { StatusBadge } from '../components/StatusBadge'
import { formatDateTime, formatDuration, formatTime } from '../lib/format'
import {
  PROGRESS_STEPS,
  STATUS_META,
  isCancellable,
  isTerminalStatus,
} from '../lib/status'
import { taskTitle } from '../lib/task'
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
    <section className="card" aria-labelledby="routing-heading">
      <div className="card-heading">
        <h2 id="routing-heading" className="card-title">
          Model routing
        </h2>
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
          </li>
        ))}
      </ol>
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

  if (!task) {
    return (
      <div className="page">
        <EmptyState
          title="Task not found"
          description="This task may have been deleted, or the link is wrong. Saved tasks are listed on the dashboard."
          action={
            <Link className="button primary" to="/">
              Back to dashboard
            </Link>
          }
        />
      </div>
    )
  }

  const meta = STATUS_META[task.status]
  const busy = pendingAction !== null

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
    <div className="page">
      <header className="page-header task-header">
        <div>
          <Link className="back-link" to="/">
            ← Back to dashboard
          </Link>
          <div className="title-row">
            <h1>{taskTitle(task)}</h1>
            <StatusBadge status={task.status} />
          </div>
          <p className="page-lede">{meta.description}</p>
        </div>
      </header>

      {actionError ? (
        <Notice tone="danger" title="Action could not be completed">
          <p>{actionError}</p>
        </Notice>
      ) : null}

      {task.errorMessage ? (
        <Notice tone="danger" title="Run failed">
          <p>{task.errorMessage}</p>
        </Notice>
      ) : null}

      <div className="detail-grid">
        <section className="card" aria-labelledby="summary-heading">
          <h2 id="summary-heading" className="card-title">
            Summary
          </h2>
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
              <a className="text-link" href={task.runUrl} target="_blank" rel="noreferrer noopener">
                Open run logs
              </a>
            </p>
          ) : null}
        </section>

        <section className="card" aria-labelledby="next-step-heading">
          <h2 id="next-step-heading" className="card-title">
            Next step
          </h2>

          {task.status === 'queued' && !providerConfigured ? (
            <p className="muted">
              Waiting for a runner. This task is saved on your private server and has not been sent
              anywhere. Remote execution is not connected.
            </p>
          ) : null}

          {task.status === 'queued' && providerConfigured ? (
            <div>
              <p className="muted">
                {pendingAction === 'start'
                  ? 'Starting the GitHub Actions workflow…'
                  : 'This task is queued and ready to run on GitHub Actions.'}
              </p>
              {pendingAction !== 'start' ? (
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
            <p className="muted">
              The GitHub Actions workflow is running. Logs, test results, changed files, and any
              pull request appear here as the runner reports them.
            </p>
          ) : null}

          {task.status === 'needs_approval' ? (
            <p className="muted">
              {task.approvalNote ??
                'Checks passed. The execution provider is waiting for your approval before opening a pull request.'}
            </p>
          ) : null}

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
          ) : isTerminalStatus(task.status) ? (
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
          ) : null}
        </section>
      </div>

      <section className="card" aria-labelledby="prompt-heading">
        <h2 id="prompt-heading" className="card-title">
          Prompt
        </h2>
        <p className="prompt-text">{task.prompt}</p>
      </section>

      <section className="card" aria-labelledby="progress-heading">
        <h2 id="progress-heading" className="card-title">
          Progress
        </h2>
        <TaskProgress task={task} />
      </section>

      <TaskModelRouting task={task} />

      <section className="card" aria-labelledby="logs-heading">
        <div className="card-heading">
          <h2 id="logs-heading" className="card-title">
            Logs
          </h2>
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

      <section className="card" aria-labelledby="tests-heading">
        <h2 id="tests-heading" className="card-title">
          Test results
        </h2>
        {task.tests.length === 0 ? (
          <p className="muted">
            No test results yet. The project's configured checks run inside the remote runner.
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

      <section className="card" aria-labelledby="files-heading">
        <div className="card-heading">
          <h2 id="files-heading" className="card-title">
            Changed files
          </h2>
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

      <section className="card" aria-labelledby="pull-request-heading">
        <h2 id="pull-request-heading" className="card-title">
          Pull request
        </h2>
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
  )
}
