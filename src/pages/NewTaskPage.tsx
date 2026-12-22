import { Link } from 'react-router-dom'
import { TaskComposer } from '../components/TaskComposer'
import { EmptyState, Notice } from '../components/StateViews'
import { useGitHubActionsConfigured } from '../providers/githubActions'
import { useTaskStore } from '../store/TaskStore'

export default function NewTaskPage() {
  const { projects } = useTaskStore()
  const providerConfigured = useGitHubActionsConfigured()

  return (
    <div className="page new-task-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">New task</p>
          <h1>Create a task</h1>
          <p className="page-lede">
            Describe the change you want. The task will run on a new branch and prepare a pull
            request for your review — never directly on the default branch.
          </p>
        </div>
      </header>

      {projects.length === 0 ? (
        <EmptyState
          title="Register a project first"
          description="Tasks can only target projects you explicitly register. Add a GitHub repository, then come back to create a task."
          action={
            <Link className="button primary" to="/projects">
              Register a project
            </Link>
          }
        />
      ) : (
        <>
          {!providerConfigured ? (
            <Notice tone="warning" title="This task will be queued, not started">
              <p>
                Remote execution is not connected. The task is saved to your private server and
                stays <strong>Queued</strong> until the execution provider is configured.
              </p>
            </Notice>
          ) : null}

          <TaskComposer variant="page" autoFocus hideProviderHint />
        </>
      )}
    </div>
  )
}
