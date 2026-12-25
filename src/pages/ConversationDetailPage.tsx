import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../api/client'
import { ComposerAssist } from '../components/ComposerAssist'
import { StatusBadge } from '../components/StatusBadge'
import { Notice } from '../components/StateViews'
import { useComposerAssist } from '../hooks/useComposerAssist'
import { MAX_COMPOSER_CHARS } from '../lib/composerAssist'
import { formatDateTime } from '../lib/format'
import { api } from '../api/client'
import type {
  ChangedFile,
  Conversation,
  ConversationMessage,
  Task,
} from '../types'

function TaskResultDetails({ task }: { task: Task }) {
  return (
    <div className="details-subsection">
      <div className="response-section-heading">
        <h4>Task details</h4>
        <StatusBadge status={task.status} />
      </div>
      <dl className="meta-list">
        <div>
          <dt>Branch</dt>
          <dd>{task.branchName}</dd>
        </div>
        {task.errorMessage ? (
          <div>
            <dt>Error</dt>
            <dd>{task.errorMessage}</dd>
          </div>
        ) : null}
        {task.pullRequest ? (
          <div>
            <dt>Pull request</dt>
            <dd>
              <a
                className="text-link"
                href={task.pullRequest.url}
                target="_blank"
                rel="noreferrer noopener"
              >
                {task.pullRequest.url.replace(/^https:\/\/github\.com\//, '')}
              </a>
            </dd>
          </div>
        ) : null}
      </dl>
      {task.logs.length > 0 ? (
        <div>
          <h5>Logs</h5>
          <ul className="log-list">
            {task.logs.map((log) => (
              <li key={log.id} className="log-entry">
                <span className="log-meta">
                  <span className={`log-level log-level-${log.level}`}>{log.level}</span>
                  <span>{formatDateTime(log.at)}</span>
                </span>
                <span className="log-message">{log.message}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {task.tests.length > 0 ? (
        <div>
          <h5>Tests</h5>
          <ul className="test-list">
            {task.tests.map((test) => (
              <li
                key={test.id}
                className={`test-row test-outcome-${test.outcome}`}
                title={test.details}
              >
                <span className="test-name">{test.name}</span>
                <span className="badge badge-neutral">{test.outcome}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {task.changedFiles.length > 0 ? (
        <div>
          <h5>Changed files</h5>
          <ul className="file-list">
            {task.changedFiles.map((file: ChangedFile, index: number) => (
              <li key={`${file.path}-${index}`} className={`file-row file-change change-${file.change}`}>
                <span className="file-path">{file.path}</span>
                <span className="badge badge-neutral">{file.change}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function MessageView({ message }: { message: ConversationMessage }) {
  return (
    <article className={`card message ${message.role === 'user' ? 'message-user' : 'message-agent'}`}>
      <div className="message-meta">
        <span className="badge badge-neutral">{message.role}</span>
        <span className="muted small">{formatDateTime(message.createdAt)}</span>
      </div>
      <p className="message-bubble">{message.content}</p>
      {message.task ? <TaskResultDetails task={message.task} /> : null}
      {message.run ? (
        <div className="details-subsection">
          <h4>Execution run</h4>
          <dl className="meta-list">
            <div>
              <dt>Status</dt>
              <dd>{message.run.status}</dd>
            </div>
            {message.run.runUrl ? (
              <div>
                <dt>Run</dt>
                <dd>
                  <a
                    className="text-link"
                    href={message.run.runUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {message.run.runUrl.replace(/^https:\/\/github\.com\//, '')}
                  </a>
                </dd>
              </div>
            ) : null}
            {message.run.pullRequest ? (
              <div>
                <dt>Pull request</dt>
                <dd>{message.run.pullRequest.url}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}
    </article>
  )
}

export default function ConversationDetailPage() {
  const { conversationId } = useParams<{ conversationId: string }>()
  const [conversation, setConversation] = useState<{
    conversation: Conversation
    messages: ConversationMessage[]
  } | null>(null)
  const [content, setContent] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [title, setTitle] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [projectChats, setProjectChats] = useState<Conversation[]>([])
  const attemptedStarts = useRef(new Set<string>())
  const assist = useComposerAssist({ value: content, setValue: setContent })

  async function load() {
    if (!conversationId) return
    try {
      const result = await api.getConversation(conversationId)
      setConversation(result)
      setTitle((current) => current || result.conversation.title)
      setProjectChats(await api.listConversations(result.conversation.projectId))
    } catch (error) {
      setConversation(null)
      setFormError(error instanceof Error ? error.message : 'Could not load the conversation.')
    }
  }

  useEffect(() => {
    void load()
  }, [conversationId])

  useEffect(() => {
    const queued = conversation?.messages.find((message) => message.task?.status === 'queued')?.task
    if (!queued || attemptedStarts.current.has(queued.id)) return
    attemptedStarts.current.add(queued.id)
    void api.startConversationTask(queued.id).then(load).catch((error) => {
      setFormError(error instanceof Error ? error.message : 'Could not start the request.')
    })
  }, [conversation])

  useEffect(() => {
    if (!conversationId || !conversation?.messages.some((message) => message.task?.status === 'running')) return
    const timer = window.setInterval(() => {
      const active = conversation.messages.find((message) => message.task?.status === 'running')?.task
      if (active) void api.syncConversationTask(active.id).then(load).catch((error) => {
        setFormError(error instanceof Error ? error.message : 'Could not refresh the request.')
      })
    }, 3000)
    return () => window.clearInterval(timer)
  }, [conversationId, conversation])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)
    if (!conversationId || !content.trim() || assist.busy) return
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    const shouldRun = submitter?.dataset.action === 'run'
    setSubmitting(true)
    try {
      const result = await api.submitConversationMessage(conversationId, content.trim(), shouldRun)
      setContent('')
      assist.reset()
      if (shouldRun && result.task) {
        attemptedStarts.current.add(result.task.id)
        try { await api.startConversationTask(result.task.id) } catch (error) { setFormError(error instanceof Error ? error.message : 'Request queued, but the run could not start.') }
      }
      await load()
    } catch (error) {
      setFormError(
        error instanceof ApiError ? error.message : 'Could not submit the message.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  async function handleRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setRenameError(null)
    if (!conversationId) return
    try {
      const updated = await api.updateConversation(conversationId, { title })
      setConversation((current) => (current ? { ...current, conversation: updated.conversation } : current))
    } catch (error) {
      setRenameError(error instanceof ApiError ? error.message : 'Could not rename the conversation.')
    }
  }

  async function handleArchive() {
    if (!conversationId || !conversation) return
    try {
      const result = await api.archiveConversation(conversation.conversation.id)
      setConversation((current) =>
        current ? { ...current, conversation: result.conversation } : current,
      )
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : 'Could not archive the conversation.')
    }
  }

  async function handleStart(taskId: string) {
    setFormError(null)
    try {
      await api.startConversationTask(taskId)
      await load()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not start the request.')
    }
  }

  if (!conversation) {
    return (
      <div className="page">
        <p className="muted">Loading conversation…</p>
        {formError ? (
          <Notice tone="danger" title="Could not load the conversation">
            {formError}
          </Notice>
        ) : null}
      </div>
    )
  }

  return (
    <div className="page chat-page">
      <aside className="card conversation-sidebar" aria-label="Project conversations">
        <div className="section-header"><h2>Project chats</h2><Link className="button primary" to={`/projects/${conversation.conversation.projectId}`}>New chat</Link></div>
        <div className="conversation-sidebar-list">{projectChats.map((chat) => <Link key={chat.id} className={chat.id === conversation.conversation.id ? 'conversation-sidebar-item active' : 'conversation-sidebar-item'} to={`/conversations/${chat.id}`}>{chat.title || 'Untitled conversation'}</Link>)}</div>
      </aside>
      <main className="conversation-main">
      <header className="page-header">
        <div>
          <p className="eyebrow">Conversation</p>
          <h1>{conversation.conversation.title || 'Untitled conversation'}</h1>
          <p className="page-lede">
            {conversation.messages.length}{' '}
            {conversation.messages.length === 1 ? 'message' : 'messages'}
          </p>
        </div>
        <div className="page-actions">
          <Link className="button secondary" to="/conversations">
            Back to conversations
          </Link>
          <button type="button" className="button ghost danger-text" onClick={() => void handleArchive()}>
            {conversation.conversation.archived ? 'Unarchive' : 'Archive'}
          </button>
        </div>
      </header>

      <section className="section" aria-labelledby="rename-heading">
        <form className="card form" onSubmit={handleRename}>
          <div className="field">
            <label htmlFor="conversation-rename">Title</label>
            <input
              id="conversation-rename"
              type="text"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            {renameError ? (
              <p className="field-error" role="alert">
                {renameError}
              </p>
            ) : null}
          </div>
          <div className="form-actions">
            <button type="submit" className="button primary">
              Save title
            </button>
          </div>
        </form>
      </section>

      {conversation.conversation.archived ? (
        <Notice tone="warning" title="Conversation archived">
          This conversation is archived. New messages are rejected.
        </Notice>
      ) : null}

      <section className="section" aria-label="Conversation messages">
        {conversation.messages.map((message) => (
          <div key={message.id}>
            <MessageView message={message} />
            {message.task?.status === 'queued' ? (
              <button type="button" className="button secondary" onClick={() => void handleStart(message.task!.id)}>
                Start request
              </button>
            ) : null}
          </div>
        ))}
      </section>

      <section className="section" aria-label="Follow-up composer">
        <form className="card form" onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="conversation-composer">Follow-up request</label>
            <textarea
              id="conversation-composer"
              value={content}
              onChange={(event) => setContent(event.target.value)}
              maxLength={MAX_COMPOSER_CHARS}
              placeholder="Add another request for this conversation. One active request at a time."
            />
          </div>
          <ComposerAssist state={assist} />
          {formError ? (
            <Notice tone="danger" title="Message not submitted">
              <p>{formError}</p>
            </Notice>
          ) : null}
          <div className="form-actions">
            <button type="submit" data-action="send" className="button secondary" disabled={submitting || assist.busy || !content.trim() || conversation.conversation.archived}>{submitting ? 'Sending…' : 'Send'}</button>
            <button type="submit" data-action="run" className="button primary" disabled={submitting || assist.busy || !content.trim() || conversation.conversation.archived || conversation.messages.some((message) => message.task && ['queued', 'running', 'needs_approval'].includes(message.task.status))}>Run task</button>
          </div>
        </form>
      </section>
      </main>
    </div>
  )
}
