import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError, api } from '../api/client'
import { ComposerAssist } from '../components/ComposerAssist'
import { ExpandableText } from '../components/ExpandableText'
import { ChevronDownIcon, ExternalLinkIcon, SendIcon } from '../components/Icons'
import { StatusBadge } from '../components/StatusBadge'
import { EmptyState, Notice, PageLoading } from '../components/StateViews'
import { useComposerAssist } from '../hooks/useComposerAssist'
import { MAX_COMPOSER_CHARS } from '../lib/composerAssist'
import { formatDateTime, formatDuration, formatTime } from '../lib/format'
import { PROGRESS_STEPS, STATUS_META } from '../lib/status'
import { agentProvider } from '../providers/AgentProvider'
import type {
  Conversation,
  ConversationMessage,
  ExecutionRunSummary,
  Task,
  TaskStatus,
} from '../types'

const ACTIVE_TASK_STATUSES: readonly TaskStatus[] = [
  'queued',
  'running',
  'needs_approval',
]

function isActiveTask(task: Task): boolean {
  return ACTIVE_TASK_STATUSES.includes(task.status)
}

function externalLabel(url: string): string {
  return url.replace(/^https:\/\/github\.com\//, '')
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
    <ol className="timeline" aria-label={`Task progress: ${STATUS_META[task.status].label}`}>
      {steps.map((status, index) => {
        const meta = STATUS_META[status]
        const state =
          index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming'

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

function ResultStats({ task }: { task: Task }) {
  const passed = task.tests.filter((test) => test.outcome === 'passed').length
  const failed = task.tests.filter((test) => test.outcome === 'failed').length
  return (
    <div className="result-stats" aria-label="Result summary">
      <span className="stat-chip">
        {task.changedFiles.length}{' '}
        {task.changedFiles.length === 1 ? 'file' : 'files'} changed
      </span>
      <span className="stat-chip">
        {task.tests.length === 0
          ? 'No test results reported'
          : `${passed} of ${task.tests.length} tests passed`}
      </span>
      {failed > 0 ? (
        <span className="stat-chip stat-chip-danger">
          {failed} {failed === 1 ? 'test' : 'tests'} failed
        </span>
      ) : null}
    </div>
  )
}
function TaskDetailsPanel({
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
            <TaskProgress task={task} />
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
function AgentTaskCard({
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
              <TaskProgress task={task} />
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

function SimpleAgentMessage({ message }: { message: ConversationMessage }) {
  return (
    <article className="message message-agent" aria-label="Agent message">
      <span className="message-avatar agent-avatar" aria-hidden="true">
        OA
      </span>
      <div className="message-body">
        <div className="message-meta">
          <span className="message-author">{agentProvider.label}</span>
          <span aria-hidden="true">·</span>
          <time dateTime={message.createdAt}>{formatDateTime(message.createdAt)}</time>
        </div>
        <div className="message-bubble agent-bubble">
          <ExpandableText text={message.content} className="message-text" />
          {message.run?.runUrl || message.run?.pullRequest ? (
            <div className="task-card-links">
              {message.run.runUrl ? (
                <a
                  className="text-link inline-link"
                  href={message.run.runUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Open GitHub Actions run
                  <ExternalLinkIcon width={14} height={14} />
                </a>
              ) : null}
              {message.run.pullRequest ? (
                <a
                  className="text-link inline-link"
                  href={message.run.pullRequest.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Open pull request
                  <ExternalLinkIcon width={14} height={14} />
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </article>
  )
}

export default function ConversationDetailPage() {
  const { conversationId } = useParams<{ conversationId: string }>()
  const navigate = useNavigate()
  const [conversation, setConversation] = useState<{
    conversation: Conversation
    messages: ConversationMessage[]
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [projectChats, setProjectChats] = useState<Conversation[]>([])
  const [content, setContent] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [submittingAction, setSubmittingAction] = useState<'send' | 'run' | null>(null)
  const [startError, setStartError] = useState<{ taskId: string; message: string } | null>(
    null,
  )
  const [startingTaskId, setStartingTaskId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [archiving, setArchiving] = useState(false)
  const [title, setTitle] = useState('')
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameError, setRenameError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const attemptedStarts = useRef(new Set<string>())
  const loadedConversationId = useRef<string | null>(null)
  const loadSequence = useRef(0)
  const formRef = useRef<HTMLFormElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const removeButtonRef = useRef<HTMLButtonElement>(null)
  const removeCancelRef = useRef<HTMLButtonElement>(null)
  const sendButtonRef = useRef<HTMLButtonElement>(null)
  const runButtonRef = useRef<HTMLButtonElement>(null)
  const renameButtonRef = useRef<HTMLButtonElement>(null)
  const timelineEndRef = useRef<HTMLDivElement>(null)
  const previousMessageCount = useRef(0)
  const assist = useComposerAssist({ value: content, setValue: setContent })
  const conversationRef = useRef(conversation)
  conversationRef.current = conversation

  const current =
    conversation && conversation.conversation.id === conversationId ? conversation : null
  const archived = current?.conversation.archived ?? false
  const activeTask =
    current?.messages
      .map((message) => message.task)
      .find((task): task is Task => Boolean(task && isActiveTask(task))) ?? null
  const queuedTask =
    current?.messages
      .map((message) => message.task)
      .find((task): task is Task => Boolean(task && task.status === 'queued')) ?? null
  const runningTaskId = activeTask?.status === 'running' ? activeTask.id : null
  async function load(options: { silent?: boolean } = {}) {
    if (!conversationId) return
    const sequence = ++loadSequence.current
    try {
      const result = await api.getConversation(conversationId)
      if (sequence !== loadSequence.current) return
      setConversation(result)
      setLoadError(null)
      setRefreshError(null)
      if (loadedConversationId.current !== result.conversation.id) {
        loadedConversationId.current = result.conversation.id
        setTitle(result.conversation.title)
        setRenameOpen(false)
        setRenameError(null)
      }
      try {
        const chats = await api.listConversations(result.conversation.projectId)
        if (sequence !== loadSequence.current) return
        setProjectChats(chats)
      } catch {
        if (sequence !== loadSequence.current) return
        setProjectChats((existing) =>
          existing.some((chat) => chat.projectId === result.conversation.projectId)
            ? existing
            : [result.conversation],
        )
      }
    } catch (error) {
      if (sequence !== loadSequence.current) return
      const message =
        error instanceof Error ? error.message : 'Could not load the conversation.'
      if (options.silent && conversationRef.current) {
        setRefreshError(message)
      } else {
        setLoadError(message)
        setConversation(null)
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false)
    }
  }

  useEffect(() => {
    loadedConversationId.current = null
    attemptedStarts.current = new Set()
    setConversation(null)
    setLoading(true)
    setLoadError(null)
    setRefreshError(null)
    setProjectChats([])
    setContent('')
    setFormError(null)
    setStartError(null)
    setStartingTaskId(null)
    setActionError(null)
    setTitle('')
    setRenameOpen(false)
    setRenameError(null)
    setRemoveOpen(false)
    setRemoveError(null)
    setRemoving(false)
    assist.reset()
    previousMessageCount.current = 0
    loadSequence.current += 1
    void load()
    return () => {
      loadSequence.current += 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId])

  useEffect(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 220)}px`
  }, [content])

  useEffect(() => {
    if (!renameOpen) return
    const input = renameInputRef.current
    if (input) {
      input.focus()
      input.select()
    }
  }, [renameOpen])

  useEffect(() => {
    if (!removeOpen) return
    removeCancelRef.current?.focus()
  }, [removeOpen])

  useEffect(() => {
    if (!current) return
    const count = current.messages.length
    const previous = previousMessageCount.current
    previousMessageCount.current = count
    if (previous === 0 || count <= previous) return
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    timelineEndRef.current?.scrollIntoView({
      block: 'end',
      behavior: reduceMotion ? 'auto' : 'smooth',
    })
  }, [current?.messages.length])
  useEffect(() => {
    if (!queuedTask || attemptedStarts.current.has(queuedTask.id)) return
    const taskId = queuedTask.id
    attemptedStarts.current.add(taskId)
    setStartingTaskId(taskId)
    setStartError((existing) => (existing?.taskId === taskId ? null : existing))
    void api
      .startConversationTask(taskId)
      .then(() => load({ silent: true }))
      .catch((error: unknown) => {
        setStartError({
          taskId,
          message: error instanceof Error ? error.message : 'Could not start the request.',
        })
      })
      .finally(() => {
        setStartingTaskId((current) => (current === taskId ? null : current))
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queuedTask?.id])

  useEffect(() => {
    if (!conversationId || !runningTaskId) return
    const timer = window.setInterval(() => {
      void api
        .syncConversationTask(runningTaskId)
        .then(() => load({ silent: true }))
        .catch((error: unknown) => {
          setRefreshError(
            error instanceof Error ? error.message : 'Could not refresh the active run.',
          )
        })
    }, 3000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, runningTaskId])

  async function handleStart(taskId: string) {
    if (startingTaskId) return
    setStartError(null)
    setActionError(null)
    setStartingTaskId(taskId)
    try {
      await api.startConversationTask(taskId)
      await load({ silent: true })
    } catch (error) {
      setStartError({
        taskId,
        message: error instanceof Error ? error.message : 'Could not start the request.',
      })
    } finally {
      setStartingTaskId((current) => (current === taskId ? null : current))
    }
  }
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)
    if (!conversationId || !content.trim() || assist.busy || submittingAction) return
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    const shouldRun = submitter?.dataset.action === 'run'
    if (shouldRun && (archived || activeTask)) return
    const messageContent = content.trim()
    setSubmittingAction(shouldRun ? 'run' : 'send')
    try {
      const result = await api.submitConversationMessage(
        conversationId,
        messageContent,
        shouldRun,
      )
      setContent('')
      assist.reset()
      if (shouldRun && result.task) {
        const taskId = result.task.id
        attemptedStarts.current.add(taskId)
        setStartError(null)
        setStartingTaskId(taskId)
        try {
          await api.startConversationTask(taskId)
        } catch (error) {
          setStartError({
            taskId,
            message:
              error instanceof Error
                ? error.message
                : 'Request queued, but the run could not start.',
          })
        } finally {
          setStartingTaskId((current) => (current === taskId ? null : current))
        }
      }
      await load({ silent: true })
    } catch (error) {
      setFormError(
        error instanceof ApiError ? error.message : 'Could not submit the message.',
      )
    } finally {
      setSubmittingAction(null)
    }
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    if (event.ctrlKey || event.metaKey) {
      if (!runDisabled) {
        event.preventDefault()
        formRef.current?.requestSubmit(runButtonRef.current)
      }
      return
    }
    if (!event.shiftKey && !sendDisabled) {
      event.preventDefault()
      formRef.current?.requestSubmit(sendButtonRef.current)
    }
  }

  function openRename() {
    setRenameError(null)
    setRemoveOpen(false)
    setRemoveError(null)
    setTitle(current?.conversation.title ?? title)
    setRenameOpen(true)
  }

  function closeRename() {
    setRenameError(null)
    setRenameOpen(false)
    setTitle(current?.conversation.title ?? '')
    window.requestAnimationFrame(() => renameButtonRef.current?.focus())
  }

  function openRemove() {
    setActionError(null)
    setRemoveError(null)
    setRenameOpen(false)
    setRenameError(null)
    setTitle(current?.conversation.title ?? '')
    setRemoveOpen(true)
  }

  function closeRemove() {
    if (removing) return
    setRemoveError(null)
    setRemoveOpen(false)
    window.requestAnimationFrame(() => removeButtonRef.current?.focus())
  }
  const trimmedContent = content.trim()
  const sendDisabled =
    submittingAction !== null || assist.busy || !trimmedContent || archived
  const runDisabled = sendDisabled || Boolean(activeTask)
  let runDisabledReason: string | null = null
  if (archived) {
    runDisabledReason =
      'This conversation is archived. Unarchive it to send messages or run tasks.'
  } else if (activeTask) {
    runDisabledReason =
      activeTask.status === 'running'
        ? 'A task is already running in this conversation. Run task is available when it finishes.'
        : activeTask.status === 'queued'
          ? 'A request is already queued in this conversation. Run task is available when it finishes.'
          : 'A task is waiting for approval. Run task is available when it is completed or cancelled.'
  } else if (assist.busy) {
    runDisabledReason = 'Finish the current enhancement or recording action before running a task.'
  }
  const composerDescribedBy = runDisabledReason
    ? 'conversation-composer-help conversation-run-reason'
    : 'conversation-composer-help'

  async function handleRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!conversationId || renaming) return
    setRenameError(null)
    const nextTitle = title.trim()
    setRenaming(true)
    try {
      const updated = await api.updateConversation(conversationId, { title: nextTitle })
      setConversation((existing) =>
        existing ? { ...existing, conversation: updated.conversation } : existing,
      )
      setProjectChats((chats) =>
        chats.map((chat) => (chat.id === updated.conversation.id ? updated.conversation : chat)),
      )
      setTitle(updated.conversation.title)
      setRenameOpen(false)
      window.requestAnimationFrame(() => renameButtonRef.current?.focus())
    } catch (error) {
      setRenameError(
        error instanceof ApiError ? error.message : 'Could not rename the conversation.',
      )
    } finally {
      setRenaming(false)
    }
  }

  async function handleArchive() {
    if (!conversationId || !current || archiving) return
    setActionError(null)
    setRemoveOpen(false)
    setRemoveError(null)
    setArchiving(true)
    try {
      const result = await api.archiveConversation(current.conversation.id)
      setConversation((existing) =>
        existing ? { ...existing, conversation: result.conversation } : existing,
      )
      setProjectChats((chats) =>
        chats.map((chat) =>
          chat.id === result.conversation.id ? result.conversation : chat,
        ),
      )
    } catch (error) {
      setActionError(
        error instanceof ApiError ? error.message : 'Could not archive the conversation.',
      )
    } finally {
      setArchiving(false)
    }
  }

  async function handleRemove() {
    if (!conversationId || !current || removing) return
    if (activeTask) {
      setRemoveError('Cancel the active request before removing this conversation.')
      return
    }
    setActionError(null)
    setRemoveError(null)
    setRemoving(true)
    try {
      await api.deleteConversation(current.conversation.id)
      setRemoveOpen(false)
      navigate('/conversations', { replace: true })
    } catch (error) {
      setRemoveError(
        error instanceof ApiError ? error.message : 'Could not remove the conversation.',
      )
    } finally {
      setRemoving(false)
    }
  }
  if (!current) {
    if (loadError && !loading) {
      return (
        <div className="page conversation-page">
          <Notice tone="danger" title="Could not load the conversation">
            <p>{loadError}</p>
          </Notice>
          <div className="button-row">
            <Link className="button primary" to="/conversations">
              Back to conversations
            </Link>
          </div>
        </div>
      )
    }
    return (
      <div className="page conversation-page">
        <PageLoading label="Loading conversation" />
      </div>
    )
  }

  const agentTaskIds = new Set<string>()
  for (const message of current.messages) {
    if (message.role === 'agent') {
      const id = message.task?.id ?? message.taskId
      if (id) agentTaskIds.add(id)
    }
  }
  const sidebarChats = projectChats.some((chat) => chat.id === current.conversation.id)
    ? projectChats
    : [current.conversation, ...projectChats]

  return (
    <div className="page conversation-page">
      <div className="conversation-layout">
        <aside className="card conversation-sidebar" aria-label="Project conversations">
          <div className="conversation-sidebar-head">
            <div>
              <h2>Project chats</h2>
              <p className="muted small">
                {sidebarChats.length} {sidebarChats.length === 1 ? 'chat' : 'chats'}
              </p>
            </div>
            <Link
              className="button secondary"
              to={`/projects/${current.conversation.projectId}`}
            >
              New chat
            </Link>
          </div>
          <nav aria-label="Project conversations list">
            <ul className="conversation-sidebar-list">
              {sidebarChats.map((chat) => (
                <li key={chat.id}>
                  <Link
                    className={`conversation-sidebar-item${
                      chat.id === current.conversation.id ? ' active' : ''
                    }`}
                    to={`/conversations/${chat.id}`}
                    aria-current={
                      chat.id === current.conversation.id ? 'page' : undefined
                    }
                  >
                    <span className="conversation-sidebar-title">
                      {chat.title || 'Untitled conversation'}
                    </span>
                    {chat.archived ? <span className="badge">Archived</span> : null}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </aside>
        <section className="conversation-main" aria-label="Current conversation">
          <header className="conversation-header">
            <div className="conversation-header-top">
              <Link className="back-link" to="/conversations">
                ← Conversations
              </Link>
              <div className="page-actions conversation-header-actions">
                <button
                  ref={renameButtonRef}
                  type="button"
                  className="button ghost small"
                  onClick={() => (renameOpen ? closeRename() : openRename())}
                  aria-expanded={renameOpen}
                  aria-controls="conversation-rename-panel"
                >
                  {renameOpen ? 'Close rename' : 'Rename'}
                </button>
                <button
                  type="button"
                  className={`button ghost small${archived ? '' : ' danger-text'}`}
                  onClick={() => void handleArchive()}
                  disabled={archiving}
                >
                  {archiving
                    ? archived
                      ? 'Unarchiving…'
                      : 'Archiving…'
                    : archived
                      ? 'Unarchive'
                      : 'Archive'}
                </button>
                <button
                  ref={removeButtonRef}
                  type="button"
                  className="button ghost small danger-text"
                  onClick={() => (removeOpen ? closeRemove() : openRemove())}
                  disabled={removing || (Boolean(activeTask) && !removeOpen)}
                  aria-expanded={removeOpen}
                  aria-controls="conversation-remove-panel"
                  aria-describedby={
                    activeTask && !removeOpen ? 'conversation-remove-reason' : undefined
                  }
                  title={
                    activeTask && !removeOpen
                      ? 'Cancel the active request before removing this conversation.'
                      : undefined
                  }
                >
                  {removing ? 'Removing…' : removeOpen ? 'Close remove' : 'Remove'}
                </button>
              </div>
            </div>
            {activeTask && !removeOpen ? (
              <p id="conversation-remove-reason" className="hint conversation-remove-hint">
                Cancel the active request before removing this conversation.
              </p>
            ) : null}
            <div className="conversation-title-row">
              <div className="conversation-title-copy">
                <p className="eyebrow">Conversation</p>
                <h1>{current.conversation.title || 'Untitled conversation'}</h1>
                <p className="page-lede conversation-meta">
                  <span>
                    {current.messages.length}{' '}
                    {current.messages.length === 1 ? 'message' : 'messages'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Updated {formatDateTime(current.conversation.updatedAt)}</span>
                  {archived ? <span className="badge">Archived</span> : null}
                </p>
              </div>
              {activeTask ? (
                <div className="conversation-active-status">
                  <StatusBadge status={activeTask.status} />
                  <span>
                    {activeTask.status === 'running'
                      ? 'Agent working'
                      : activeTask.status === 'queued'
                        ? 'Request queued'
                        : 'Awaiting approval'}
                  </span>
                </div>
              ) : null}
            </div>
            {renameOpen ? (
              <form
                id="conversation-rename-panel"
                className="card conversation-rename-form"
                onSubmit={(event) => void handleRename(event)}
                noValidate
              >
                <div className="field">
                  <label htmlFor="conversation-rename">Conversation title</label>
                  <input
                    ref={renameInputRef}
                    id="conversation-rename"
                    type="text"
                    value={title}
                    maxLength={200}
                    onChange={(event) => setTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') closeRename()
                    }}
                    aria-invalid={Boolean(renameError)}
                    aria-describedby="conversation-rename-hint"
                  />
                  <p id="conversation-rename-hint" className="hint">
                    Shown in project chats. Up to 200 characters.
                  </p>
                  {renameError ? (
                    <p className="field-error" role="alert">
                      {renameError}
                    </p>
                  ) : null}
                </div>
                <div className="form-actions">
                  <button
                    type="submit"
                    className="button primary small"
                    disabled={renaming}
                  >
                    {renaming ? 'Saving…' : 'Save title'}
                  </button>
                  <button
                    type="button"
                    className="button ghost small"
                    onClick={closeRename}
                    disabled={renaming}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : null}
            {removeOpen ? (
              <div
                id="conversation-remove-panel"
                className="inline-confirm conversation-remove-panel"
                role="alertdialog"
                aria-labelledby="conversation-remove-title"
                aria-describedby="conversation-remove-description"
                onKeyDown={(event) => {
                  if (event.key === 'Escape') closeRemove()
                }}
              >
                <p id="conversation-remove-title" className="conversation-remove-title">
                  Remove this conversation?
                </p>
                <p id="conversation-remove-description">
                  This permanently deletes “{current.conversation.title || 'Untitled conversation'}”
                  and its messages. Tasks and run history from this conversation stay in the
                  project.
                </p>
                {activeTask ? (
                  <p className="field-error">
                    Cancel the active request before removing this conversation.
                  </p>
                ) : null}
                {removeError ? (
                  <p className="field-error" role="alert">
                    {removeError}
                  </p>
                ) : null}
                <div className="button-row conversation-remove-actions">
                  <button
                    ref={removeCancelRef}
                    type="button"
                    className="button secondary small"
                    onClick={closeRemove}
                    disabled={removing}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="button danger small"
                    onClick={() => void handleRemove()}
                    disabled={removing || Boolean(activeTask)}
                  >
                    {removing ? 'Removing…' : 'Remove conversation'}
                  </button>
                </div>
              </div>
            ) : null}
          </header>

          {actionError ? (
            <Notice tone="danger" title="Action could not be completed">
              <p>{actionError}</p>
            </Notice>
          ) : null}
          {refreshError ? (
            <Notice tone="warning" title="Could not refresh the active run">
              <p>{refreshError} Retrying automatically…</p>
            </Notice>
          ) : null}
          {archived ? (
            <Notice tone="warning" title="Conversation archived">
              <p>New messages are rejected while this conversation is archived. Unarchive it to continue.</p>
            </Notice>
          ) : null}
          <section className="conversation-timeline-section" aria-label="Conversation messages">
            {current.messages.length === 0 ? (
              <EmptyState
                title="Start this conversation"
                description="Send a message to save a note with an automatic acknowledgment, or use Run task to start a coding run on a branch."
              />
            ) : (
              <div
                className="conversation conversation-timeline"
                role="log"
                aria-live="polite"
                aria-relevant="additions"
              >
                {current.messages.map((message) => (
                  <Fragment key={message.id}>
                    {message.role === 'user' ? (
                      <>
                        <article className="message message-user" aria-label="Your message">
                          <span className="message-avatar" aria-hidden="true">
                            You
                          </span>
                          <div className="message-body">
                            <div className="message-meta">
                              <span className="message-author">You</span>
                              <time dateTime={message.createdAt}>
                                {formatDateTime(message.createdAt)}
                              </time>
                            </div>
                            <div className="message-bubble user-bubble">
                              <ExpandableText text={message.content} className="message-text" />
                            </div>
                          </div>
                        </article>
                        {message.task && !agentTaskIds.has(message.task.id) ? (
                          <AgentTaskCard
                            task={message.task}
                            run={message.run}
                            starting={startingTaskId === message.task.id}
                            startError={
                              startError?.taskId === message.task.id
                                ? startError.message
                                : null
                            }
                            onStart={(taskId) => void handleStart(taskId)}
                          />
                        ) : null}
                      </>
                    ) : message.task ? (
                      <AgentTaskCard
                        task={message.task}
                        run={message.run}
                        summary={message.content}
                        starting={startingTaskId === message.task.id}
                        startError={
                          startError?.taskId === message.task.id
                            ? startError.message
                            : null
                        }
                        onStart={(taskId) => void handleStart(taskId)}
                      />
                    ) : (
                      <SimpleAgentMessage message={message} />
                    )}
                  </Fragment>
                ))}
              </div>
            )}
          </section>
          <div className="conversation-composer-dock">
            {activeTask ? (
              <div className="conversation-active-bar" role="status" aria-live="polite">
                <StatusBadge status={activeTask.status} />
                <span>
                  <strong>
                    {activeTask.status === 'running'
                      ? 'Agent is working.'
                      : activeTask.status === 'queued'
                        ? 'Request queued.'
                        : 'Waiting for approval.'}
                  </strong>{' '}
                  <span className="active-bar-detail">
                    {activeTask.status === 'running'
                      ? 'Results update automatically; you can still Send a message.'
                      : activeTask.status === 'queued'
                        ? 'Starting automatically when a provider is available.'
                        : 'Review the task before another run can start.'}
                  </span>
                </span>
              </div>
            ) : null}
            <form
              ref={formRef}
              className="composer conversation-composer"
              onSubmit={(event) => void handleSubmit(event)}
              noValidate
            >
              <div className="composer-field">
                <label htmlFor="conversation-composer" className="composer-label">
                  Follow-up request
                </label>
                <textarea
                  ref={textareaRef}
                  id="conversation-composer"
                  value={content}
                  onChange={(event) => {
                    setContent(event.target.value)
                    setFormError(null)
                  }}
                  onKeyDown={handleComposerKeyDown}
                  rows={2}
                  maxLength={MAX_COMPOSER_CHARS}
                  placeholder={
                    archived
                      ? 'This conversation is archived. Unarchive it to continue.'
                      : activeTask
                        ? 'Send a follow-up message while the task runs, or wait to run another task…'
                        : 'Add a follow-up message or describe a task to run…'
                  }
                  disabled={archived}
                  aria-describedby={composerDescribedBy}
                  required
                />
              </div>
              <ComposerAssist state={assist} />
              {formError ? (
                <Notice tone="danger" title="Message not submitted">
                  <p>{formError}</p>
                </Notice>
              ) : null}
              <div className="conversation-composer-footer">
                <div id="conversation-composer-help" className="conversation-composer-hint">
                  <p className="hint">
                    <strong>Send</strong> saves your message and posts an automatic agent
                    acknowledgment. <strong>Run task</strong> saves it and starts a coding
                    run on a branch.
                  </p>
                  <p className="hint">
                    Enter to send · Shift+Enter for a new line · Ctrl/Cmd+Enter to run a task
                  </p>
                </div>
                {runDisabledReason ? (
                  <p id="conversation-run-reason" className="conversation-run-reason">
                    {runDisabledReason}
                  </p>
                ) : null}
                <div className="conversation-composer-actions">
                  <span className="composer-count" aria-live="polite">
                    {content.length} / {MAX_COMPOSER_CHARS.toLocaleString()}
                  </span>
                  <div className="conversation-composer-buttons">
                    <button
                      ref={sendButtonRef}
                      type="submit"
                      data-action="send"
                      className="button secondary conversation-action-button"
                      disabled={sendDisabled}
                    >
                      <SendIcon width={17} height={17} />
                      <span>{submittingAction === 'send' ? 'Sending…' : 'Send'}</span>
                    </button>
                    <button
                      ref={runButtonRef}
                      type="submit"
                      data-action="run"
                      className="button primary conversation-action-button"
                      disabled={runDisabled}
                      aria-describedby={
                        runDisabledReason ? 'conversation-run-reason' : undefined
                      }
                    >
                      <span>{submittingAction === 'run' ? 'Starting…' : 'Run task'}</span>
                    </button>
                  </div>
                </div>

              </div>
            </form>
          </div>
          <div ref={timelineEndRef} aria-hidden="true" />
        </section>
      </div>
    </div>
  )
}


