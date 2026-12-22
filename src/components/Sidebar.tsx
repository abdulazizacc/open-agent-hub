import { Link, NavLink } from 'react-router-dom'
import { appConfig } from '../config'
import { STATUS_META } from '../lib/status'
import { taskTitle } from '../lib/task'
import { agentProvider } from '../providers/AgentProvider'
import { useGitHubActionsConfigured } from '../providers/githubActions'
import { useTaskStore } from '../store/TaskStore'
import {
  CloseIcon,
  FolderIcon,
  HomeIcon,
  KeyIcon,
  LogOutIcon,
  PanelIcon,
  PlusIcon,
} from './Icons'

interface SidebarProps {
  collapsed: boolean
  mobileOpen: boolean
  signingOut: boolean
  onCloseMobile(): void
  onToggleCollapsed(): void
  onSignOut(): void
}

export function Sidebar({
  collapsed,
  mobileOpen,
  signingOut,
  onCloseMobile,
  onToggleCollapsed,
  onSignOut,
}: SidebarProps) {
  const { tasks, projects } = useTaskStore()
  const providerConfigured = useGitHubActionsConfigured()
  const agentConfigured = providerConfigured && agentProvider.isConfigured()
  const sortedTasks = [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const projectById = new Map(projects.map((project) => [project.id, project]))

  const navClass = ({ isActive }: { isActive: boolean }) =>
    isActive ? 'sidebar-nav-link sidebar-nav-link-active' : 'sidebar-nav-link'

  return (
    <aside
      id="app-sidebar"
      className={`sidebar${mobileOpen ? ' sidebar-open' : ''}${
        collapsed ? ' sidebar-collapsed' : ''
      }`}
      aria-label="Workspace navigation"
    >
      <div className="sidebar-top">
        <div className="sidebar-brand-row">
          <Link
            to="/"
            className="brand sidebar-brand"
            aria-label={`${appConfig.appName} home`}
            onClick={onCloseMobile}
          >
            <span className="brand-mark" aria-hidden="true">
              OA
            </span>
            <span className="brand-name sidebar-label">{appConfig.appName}</span>
          </Link>
          <button
            type="button"
            className="icon-button sidebar-close-mobile"
            aria-label="Close navigation"
            onClick={onCloseMobile}
          >
            <CloseIcon />
          </button>
        </div>

        <Link
          to="/tasks/new"
          className="button primary sidebar-new-task"
          onClick={onCloseMobile}
          aria-label="New task"
          title="New task"
        >
          <PlusIcon />
          <span className="sidebar-label">New task</span>
        </Link>

        <nav className="sidebar-nav" aria-label="Main">
          <NavLink
            to="/"
            end
            className={navClass}
            onClick={onCloseMobile}
            aria-label="Workspace"
            title="Workspace"
          >
            <HomeIcon />
            <span className="sidebar-label">Workspace</span>
          </NavLink>
          <NavLink
            to="/projects"
            className={navClass}
            onClick={onCloseMobile}
            aria-label="Projects"
            title="Projects"
          >
            <FolderIcon />
            <span className="sidebar-label">Projects</span>
            <span className="sidebar-count sidebar-label">{projects.length}</span>
          </NavLink>
          <NavLink
            to="/api-keys"
            className={navClass}
            onClick={onCloseMobile}
            aria-label="API keys and models"
            title="API keys and models"
          >
            <KeyIcon />
            <span className="sidebar-label">API keys &amp; models</span>
          </NavLink>
        </nav>
      </div>

      <div className="sidebar-scroll">
        <section className="sidebar-section" aria-labelledby="sidebar-tasks-heading">
          <div className="sidebar-section-header">
            <h2 id="sidebar-tasks-heading" className="sidebar-heading">
              Tasks
            </h2>
            <span className="sidebar-count">{sortedTasks.length}</span>
          </div>
          {sortedTasks.length === 0 ? (
            <p className="sidebar-empty">No tasks yet. Start one above.</p>
          ) : (
            <ul className="sidebar-task-list">
              {sortedTasks.map((task) => {
                const meta = STATUS_META[task.status]
                return (
                  <li key={task.id}>
                    <NavLink
                      to={`/tasks/${task.id}`}
                      className={({ isActive }) =>
                        isActive ? 'sidebar-task sidebar-task-active' : 'sidebar-task'
                      }
                      onClick={onCloseMobile}
                      title={taskTitle(task)}
                    >
                      <span className="sidebar-task-title">{taskTitle(task)}</span>
                      <span className="sidebar-task-meta">
                        <span
                          className={`status-dot status-dot-${meta.tone}`}
                          aria-hidden="true"
                        />
                        <span>{meta.label}</span>
                        <span aria-hidden="true">·</span>
                        <span className="sidebar-task-project">
                          {projectById.get(task.projectId)?.name ?? 'Unknown project'}
                        </span>
                      </span>
                    </NavLink>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section className="sidebar-section" aria-labelledby="sidebar-projects-heading">
          <div className="sidebar-section-header">
            <h2 id="sidebar-projects-heading" className="sidebar-heading">
              Projects
            </h2>
            <Link className="sidebar-section-link" to="/projects" onClick={onCloseMobile}>
              Manage
            </Link>
          </div>
          {projects.length === 0 ? (
            <p className="sidebar-empty">
              No projects registered yet.{' '}
              <Link className="text-link" to="/projects" onClick={onCloseMobile}>
                Register one
              </Link>
            </p>
          ) : (
            <ul className="sidebar-project-list">
              {projects.map((project) => (
                <li key={project.id}>
                  <Link to="/projects" className="sidebar-project" onClick={onCloseMobile}>
                    <FolderIcon />
                    <span className="sidebar-project-name">{project.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="sidebar-bottom">
        <div
          className="sidebar-connection"
          title={`Remote execution: ${providerConfigured ? 'connected' : 'not connected'}`}
        >
          <span
            className={`connection-dot${providerConfigured ? ' connection-dot-on' : ''}`}
            aria-hidden="true"
          />
          <span className="sidebar-connection-copy sidebar-label">
            <span className="sidebar-connection-title">Remote execution</span>
            <span className="sidebar-connection-detail">
              {providerConfigured ? 'Connected' : 'Not connected'}
              {providerConfigured ? ` · Agent ${agentConfigured ? 'ready' : 'unavailable'}` : ''}
            </span>
          </span>
        </div>

        <button
          type="button"
          className="sidebar-action"
          onClick={onSignOut}
          disabled={signingOut}
          aria-label="Sign out"
          title="Sign out"
        >
          <LogOutIcon />
          <span className="sidebar-label">{signingOut ? 'Signing out…' : 'Sign out'}</span>
        </button>

        <p className="sidebar-footnote sidebar-label">
          {appConfig.appName} · private single-user hub
        </p>

        <button
          type="button"
          className="sidebar-collapse-button"
          onClick={onToggleCollapsed}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
        >
          <PanelIcon />
          <span className="sidebar-label">Collapse sidebar</span>
        </button>
      </div>
    </aside>
  )
}
