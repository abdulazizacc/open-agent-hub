import { Link } from 'react-router-dom'
import { LegacyMigrationPanel } from '../components/LegacyMigrationPanel'
import { TaskCard } from '../components/TaskCard'
import { TaskComposer } from '../components/TaskComposer'
import { EmptyState, Notice } from '../components/StateViews'
import { agentProvider } from '../providers/AgentProvider'
import {
  executionProvider,
  useGitHubActionsConfigured,
} from '../providers/githubActions'
import { useTaskStore } from '../store/TaskStore'

export default function DashboardPage() {
  const { tasks, projects, deleteTask } = useTaskStore()
  const recentTasks = [...tasks]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6)
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const providerConfigured = useGitHubActionsConfigured()
  const agentConfigured = providerConfigured && agentProvider.isConfigured()

  return (
    <div className="page home-page">
      <LegacyMigrationPanel />

      <section className="home-hero" aria-labelledby="home-heading">
        <p className="eyebrow">Private workspace</p>
        <h1 id="home-heading">What should the agent work on?</h1>
        <p className="page-lede">
          Choose one of your registered repositories, describe the change, and follow the run as a
          conversation. Projects and tasks sync through your private server.
        </p>

        {projects.length > 0 ? (
          <TaskComposer variant="home" autoFocus hideProviderHint />
        ) : (
          <div className="home-empty-action">
            <EmptyState
              title="Register a project first"
              description="Tasks can only target projects you explicitly register. Connect GitHub or add a repository manually, then start your first task here."
              action={
                <Link className="button primary" to="/projects">
                  Register a project
                </Link>
              }
            />
          </div>
        )}
      </section>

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
          <div>
            <h2 id="connections-heading">Connections</h2>
            <p className="section-note">
              Live status from the hub server. Manage repositories on the Projects page and model
              access under API keys.
            </p>
          </div>
          <div className="page-actions">
            <Link className="button secondary small" to="/projects">
              Projects &amp; GitHub
            </Link>
            <Link className="button secondary small" to="/api-keys">
              API keys &amp; models
            </Link>
          </div>
        </div>
        <div className="connection-grid">
          <div className="connection-card">
            <div>
              <p className="connection-title">Execution provider</p>
              <p className="muted small">{executionProvider.label}</p>
            </div>
            <span
              className={`status-badge ${
                providerConfigured ? 'status-success' : 'status-neutral'
              }`}
            >
              <span className="status-indicator" aria-hidden="true" />
              {providerConfigured ? 'Connected' : 'Not connected'}
            </span>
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
            <span
              className={`status-badge ${
                agentConfigured ? 'status-success' : 'status-neutral'
              }`}
            >
              <span className="status-indicator" aria-hidden="true" />
              {agentConfigured ? 'Connected' : 'Not connected'}
            </span>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="recent-tasks-heading">
        <div className="section-header">
          <div>
            <h2 id="recent-tasks-heading">Recent tasks</h2>
            <p className="section-note">
              {tasks.length === 0
                ? 'Conversations appear here once you start a task.'
                : 'No task is open. Choose a conversation from the sidebar or list below to view its progress and results.'}
            </p>
          </div>
          {tasks.length > 0 ? (
            <span className="muted small">
              {tasks.length} saved {tasks.length === 1 ? 'task' : 'tasks'}
            </span>
          ) : null}
        </div>

        {recentTasks.length === 0 ? (
          <EmptyState
            title="No tasks yet"
            description={
              projects.length > 0
                ? 'Use the prompt composer above to describe your first change. The task is saved to your private server and stays queued until GitHub Actions execution is connected.'
                : 'Register a project above, then describe your first change. Tasks are saved to your private server and stay queued until GitHub Actions execution is connected.'
            }
          />
        ) : (
          <div className="task-list">
            {recentTasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                projectName={projectById.get(task.projectId)?.name ?? 'Unknown project'}
                onDelete={deleteTask}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
