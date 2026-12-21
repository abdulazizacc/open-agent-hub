import { Link } from 'react-router-dom'
import { LegacyMigrationPanel } from '../components/LegacyMigrationPanel'
import { TaskCard } from '../components/TaskCard'
import { EmptyState, Notice } from '../components/StateViews'
import { agentProvider } from '../providers/AgentProvider'
import {
  executionProvider,
  useGitHubActionsConfigured,
} from '../providers/githubActions'
import { useTaskStore } from '../store/TaskStore'

export default function DashboardPage() {
  const { tasks, projects } = useTaskStore()
  const recentTasks = [...tasks]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 5)
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const providerConfigured = useGitHubActionsConfigured()
  const agentConfigured = providerConfigured && agentProvider.isConfigured()

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Private workspace</p>
          <h1>Dashboard</h1>
          <p className="page-lede">
            Queue coding tasks for your own repositories and review them from any signed-in
            browser. Projects and tasks sync through your private server.
          </p>
        </div>
        <div className="page-actions">
          <Link className="button primary" to="/tasks/new">
            New task
          </Link>
          <Link className="button secondary" to="/projects">
            Projects
          </Link>
          <Link className="button secondary" to="/api-keys">
            API keys
          </Link>
        </div>
      </header>

      <LegacyMigrationPanel />

      {!providerConfigured ? (
        <Notice tone="warning" title="Remote execution is not connected">
          <p>
            New tasks are saved as <strong>Queued</strong> instead of being dispatched to GitHub
            Actions. Configure the execution provider as described in the README to enable runs.
          </p>
        </Notice>
      ) : null}

      <section className="section" aria-labelledby="connections-heading">
        <div className="section-header">
          <h2 id="connections-heading">Connections</h2>
        </div>
        <div className="connection-grid">
          <div className="connection-card">
            <div>
              <p className="connection-title">Execution provider</p>
              <p className="muted small">{executionProvider.label}</p>
            </div>
            <span className="badge">{providerConfigured ? 'Connected' : 'Not connected'}</span>
          </div>
          <div className="connection-card">
            <div>
              <p className="connection-title">Agent provider</p>
              <p className="muted small">
                {agentConfigured
                  ? `${agentProvider.label} · models are chosen from the hub's model pool.`
                  : 'Runs inside the GitHub Actions workflow once remote execution is connected.'}
              </p>
            </div>
            <span className="badge">{agentConfigured ? 'Connected' : 'Not connected'}</span>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="recent-tasks-heading">
        <div className="section-header">
          <h2 id="recent-tasks-heading">Recent tasks</h2>
          {tasks.length > 0 ? (
            <span className="muted small">
              {tasks.length} saved {tasks.length === 1 ? 'task' : 'tasks'}
            </span>
          ) : null}
        </div>

        {recentTasks.length === 0 ? (
          <EmptyState
            title="No tasks yet"
            description="Create a task for one of your registered projects. It is saved to your private server and stays queued until GitHub Actions execution is connected."
            action={
              projects.length > 0 ? (
                <Link className="button primary" to="/tasks/new">
                  Create your first task
                </Link>
              ) : (
                <Link className="button primary" to="/projects">
                  Register a project
                </Link>
              )
            }
          />
        ) : (
          <div className="task-list">
            {recentTasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                projectName={projectById.get(task.projectId)?.name ?? 'Unknown project'}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
