import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ApiError, api } from '../api/client'
import { Notice, PageLoading } from '../components/StateViews'
import type { NewProjectInput, NewTaskInput, Project, Task } from '../types'
import { useAuth } from './AuthContext'

interface RemoveProjectResult {
  ok: boolean
  message?: string
}

interface TaskStoreValue {
  projects: Project[]
  tasks: Task[]
  loading: boolean
  loadError: string | null
  addProject(input: NewProjectInput): Promise<Project>
  addGitHubProjects(repositoryIds: number[]): Promise<Project[]>
  removeProject(projectId: string): Promise<RemoveProjectResult>
  createTask(input: NewTaskInput): Promise<Task>
  cancelTask(taskId: string): Promise<void>
  deleteTask(taskId: string): Promise<boolean>
  refresh(): Promise<void>
  dismissLoadError(): void
}

const TaskStoreContext = createContext<TaskStoreValue | null>(null)

function WorkspaceGate({ children }: { children: ReactNode }) {
  return (
    <div className="auth-shell">
      <main className="auth-main">
        <div className="card auth-card">{children}</div>
      </main>
    </div>
  )
}

function LoadErrorGate({
  message,
  onRetry,
}: {
  message: string
  onRetry: () => void
}) {
  const { signOut } = useAuth()
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)

  async function handleSignOut() {
    setSigningOut(true)
    setSignOutError(null)
    try {
      await signOut()
    } catch (error) {
      setSignOutError(error instanceof Error ? error.message : 'Could not sign out.')
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <WorkspaceGate>
      <p className="eyebrow">Private workspace</p>
      <h1>Could not load your workspace</h1>
      <p className="page-lede">{message}</p>
      {signOutError ? (
        <Notice tone="danger" title="Could not sign out">
          <p>{signOutError}</p>
        </Notice>
      ) : null}
      <div className="button-row auth-actions">
        <button type="button" className="button primary" onClick={onRetry}>
          Try again
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => void handleSignOut()}
          disabled={signingOut}
        >
          {signingOut ? 'Signing out…' : 'Sign out'}
        </button>
      </div>
    </WorkspaceGate>
  )
}

export function TaskStoreProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [loading, setLoading] = useState(true)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const loadSequence = useRef(0)

  const load = useCallback(async () => {
    const requestId = ++loadSequence.current
    setLoading(true)
    setLoadError(null)
    try {
      const [nextProjects, nextTasks] = await Promise.all([
        api.listProjects(),
        api.listTasks(),
      ])
      if (requestId !== loadSequence.current) return
      setProjects(nextProjects)
      setTasks(nextTasks)
      setHasLoaded(true)
    } catch (error) {
      if (requestId !== loadSequence.current) return
      if (error instanceof ApiError && error.status === 401) return
      const message =
        error instanceof Error ? error.message : 'Could not load your workspace.'
      setLoadError(message)
      throw error instanceof Error ? error : new Error(message)
    } finally {
      if (requestId === loadSequence.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    load().catch(() => {})
    return () => {
      loadSequence.current += 1
    }
  }, [load])

  const addProject = useCallback(async (input: NewProjectInput): Promise<Project> => {
    const project = await api.createProject(input)
    setProjects((current) => [project, ...current])
    return project
  }, [])

  const addGitHubProjects = useCallback(
    async (repositoryIds: number[]): Promise<Project[]> => {
      const created = await api.addGitHubProjects(repositoryIds)
      setProjects((current) => [...created, ...current])
      return created
    },
    [],
  )

  const removeProject = useCallback(
    async (projectId: string): Promise<RemoveProjectResult> => {
      try {
        await api.deleteProject(projectId)
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          return { ok: false, message: error.message }
        }
        throw error
      }
      setProjects((current) => current.filter((project) => project.id !== projectId))
      return { ok: true }
    },
    [],
  )

  const createTask = useCallback(async (input: NewTaskInput): Promise<Task> => {
    const task = await api.createTask(input)
    setTasks((current) => [task, ...current])
    return task
  }, [])

  const cancelTask = useCallback(async (taskId: string): Promise<void> => {
    const task = await api.updateTask(taskId, { status: 'cancelled' })
    setTasks((current) => current.map((item) => (item.id === taskId ? task : item)))
  }, [])

  const deleteTask = useCallback(async (taskId: string): Promise<boolean> => {
    await api.deleteTask(taskId)
    setTasks((current) => current.filter((item) => item.id !== taskId))
    return true
  }, [])

  const dismissLoadError = useCallback(() => setLoadError(null), [])

  const value = useMemo<TaskStoreValue>(
    () => ({
      projects,
      tasks,
      loading,
      loadError,
      addProject,
      addGitHubProjects,
      removeProject,
      createTask,
      cancelTask,
      deleteTask,
      refresh: load,
      dismissLoadError,
    }),
    [
      projects,
      tasks,
      loading,
      loadError,
      addProject,
      addGitHubProjects,
      removeProject,
      createTask,
      cancelTask,
      deleteTask,
      load,
      dismissLoadError,
    ],
  )

  if (!hasLoaded && loading) {
    return (
      <WorkspaceGate>
        <PageLoading label="Loading your workspace" />
      </WorkspaceGate>
    )
  }

  if (!hasLoaded && loadError) {
    return (
      <LoadErrorGate
        message={loadError}
        onRetry={() => {
          void load().catch(() => {})
        }}
      />
    )
  }

  return <TaskStoreContext.Provider value={value}>{children}</TaskStoreContext.Provider>
}

export function useTaskStore(): TaskStoreValue {
  const value = useContext(TaskStoreContext)
  if (!value) {
    throw new Error('useTaskStore must be used inside TaskStoreProvider.')
  }
  return value
}
