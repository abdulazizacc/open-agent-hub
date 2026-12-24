import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api/client'
import { EmptyState, Notice } from '../components/StateViews'
import type { Conversation, Project } from '../types'

export default function ProjectWorkspacePage() {
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const [project, setProject] = useState<Project | null>(null)
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!projectId) return
    void Promise.all([api.listProjects(), api.listConversations(projectId)]).then(([projects, chats]) => {
      const current = projects.find((item) => item.id === projectId) ?? null
      setProject(current)
      setConversations(chats)
      if (chats.length > 0) navigate(`/conversations/${chats[0].id}`, { replace: true })
    }).catch((reason) => setError(reason instanceof Error ? reason.message : 'Could not load the project.'))
  }, [projectId, navigate])

  async function createChat() {
    if (!projectId) return
    const chat = await api.createConversation({ projectId })
    navigate(`/conversations/${chat.id}`)
  }

  return <div className="page">
    <header className="page-header"><div><p className="eyebrow">Project workspace</p><h1>{project?.name ?? 'Project'}</h1><p className="page-lede">Your latest chat opens automatically. Choose another conversation or start a new one.</p></div><Link className="button secondary" to="/projects">All projects</Link></header>
    {error ? <Notice tone="danger" title="Could not load project"><p>{error}</p></Notice> : null}
    <section className="section"><div className="section-header"><h2>Conversations</h2><button className="button primary" type="button" onClick={() => void createChat()}>New chat</button></div>
      {conversations.length === 0 ? <EmptyState title="No chats yet" description="Start a chat for this project, then send messages or run coding tasks." /> : <div className="project-list">{conversations.map((chat) => <article className="card project-card" key={chat.id}><h3><Link className="text-link" to={`/conversations/${chat.id}`}>{chat.title || 'Untitled conversation'}</Link></h3><p className="muted small">{chat.archived ? 'Archived' : 'Active'}</p></article>)}</div>}
    </section>
  </div>
}
