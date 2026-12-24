import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../api/client'
import { EmptyState, Notice } from '../components/StateViews'
import { formatDateTime } from '../lib/format'
import { api } from '../api/client'
import type { Conversation, Project } from '../types'

export default function ConversationsPage() {
  const [projects, setProjects] = useState<Project[]>([])
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [projectId, setProjectId] = useState('')
  const [title, setTitle] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)

  async function load() {
    try {
      const [projectList, conversationList] = await Promise.all([
        api.listProjects(),
        api.listConversations(),
      ])
      setProjects(projectList)
      setConversations(conversationList)
      if (projectList.length > 0) setProjectId(projectList[0].id)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not load conversations.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError(null)
    setNotice(null)
    if (!projectId) {
      setFormError('Choose a project.')
      return
    }
    setSubmitting(true)
    try {
      const conversation = await api.createConversation({
        projectId,
        ...(title.trim() ? { title: title.trim() } : {}),
      })
      setNotice(`Conversation "${conversation.title || 'Untitled'}" created.`)
      setTitle('')
      await load()
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : 'Could not create the conversation.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Conversations</p>
          <h1>Conversations</h1>
          <p className="page-lede">
            Persistent, project-scoped chat threads. Each request becomes a task with its own
            execution run, logs, tests, changed files, and pull request.
          </p>
        </div>
      </header>

      <section className="section" aria-labelledby="new-conversation-heading">
        <div className="section-header">
          <h2 id="new-conversation-heading">New conversation</h2>
        </div>
        <form className="card form" onSubmit={handleSubmit} noValidate>
          <div className="field-row">
            <div className="field">
              <label htmlFor="conversation-project">Project</label>
              <select
                id="conversation-project"
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="conversation-title">Title (optional)</label>
              <input
                id="conversation-title"
                type="text"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Add a follow-up request"
              />
            </div>
          </div>
          {formError ? (
            <Notice tone="danger" title="Conversation not created">
              <p>{formError}</p>
            </Notice>
          ) : null}
          {notice ? (
            <p className="success-message" role="status">
              {notice}
            </p>
          ) : null}
          <div className="form-actions">
            <button type="submit" className="button primary" disabled={submitting || projects.length === 0}>
              {submitting ? 'Creating…' : 'Create conversation'}
            </button>
          </div>
        </form>
      </section>

      <section className="section" aria-labelledby="conversation-list-heading">
        <div className="section-header">
          <h2 id="conversation-list-heading">Conversations</h2>
          <span className="muted small">{conversations.length}</span>
        </div>
        {loading ? (
          <p className="muted">Loading conversations…</p>
        ) : conversations.length === 0 ? (
          <EmptyState
            title="No conversations yet"
            description="Create a conversation to keep several follow-up coding requests about the same task in one thread."
          />
        ) : (
          <div className="project-list">
            {conversations.map((conversation) => {
              const project = projects.find((item) => item.id === conversation.projectId)
              return (
                <article className="card project-card" key={conversation.id}>
                  <div className="project-card-header">
                    <div>
                      <h3>
                        <Link className="text-link" to={`/conversations/${conversation.id}`}>
                          {conversation.title || 'Untitled conversation'}
                        </Link>
                      </h3>
                      <span className="muted small">{project?.name ?? 'Unknown project'}</span>
                    </div>
                    {conversation.archived ? (
                      <span className="badge badge-neutral">Archived</span>
                    ) : (
                      <span className="badge">Active</span>
                    )}
                  </div>
                  <dl className="meta-list">
                    <div>
                      <dt>Created</dt>
                      <dd>{formatDateTime(conversation.createdAt)}</dd>
                    </div>
                    <div>
                      <dt>Updated</dt>
                      <dd>{formatDateTime(conversation.updatedAt)}</dd>
                    </div>
                  </dl>
                </article>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
