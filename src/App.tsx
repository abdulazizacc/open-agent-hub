import { Suspense, lazy, type ReactNode } from 'react'
import { Route, Routes } from 'react-router-dom'
import { Layout } from './components/Layout'
import { PageLoading } from './components/StateViews'
import LoginPage from './pages/LoginPage'
import { useAuth } from './store/AuthContext'
import { TaskStoreProvider } from './store/TaskStore'

const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const NewTaskPage = lazy(() => import('./pages/NewTaskPage'))
const ProjectsPage = lazy(() => import('./pages/ProjectsPage'))
const ProjectWorkspacePage = lazy(() => import('./pages/ProjectWorkspacePage'))
const ApiKeysPage = lazy(() => import('./pages/ApiKeysPage'))
const TaskDetailPage = lazy(() => import('./pages/TaskDetailPage'))
const ConversationsPage = lazy(() => import('./pages/ConversationsPage'))
const ConversationDetailPage = lazy(() => import('./pages/ConversationDetailPage'))
const GitHubCallbackPage = lazy(() => import('./pages/GitHubCallbackPage'))
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'))

function LazyPage({ children }: { children: ReactNode }) {
  return <Suspense fallback={<PageLoading />}>{children}</Suspense>
}

export default function App() {
  const { status } = useAuth()

  if (status === 'checking') {
    return (
      <div className="auth-shell">
        <main className="auth-main">
          <div className="card auth-card">
            <PageLoading label="Checking your session" />
          </div>
        </main>
      </div>
    )
  }

  if (status === 'signed_out') {
    return <LoginPage />
  }

  return (
    <TaskStoreProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route
            index
            element={
              <LazyPage>
                <DashboardPage />
              </LazyPage>
            }
          />
          <Route
            path="tasks/new"
            element={
              <LazyPage>
                <NewTaskPage />
              </LazyPage>
            }
          />
          <Route
            path="tasks/:taskId"
            element={
              <LazyPage>
                <TaskDetailPage />
              </LazyPage>
            }
          />
          <Route
            path="conversations"
            element={
              <LazyPage>
                <ConversationsPage />
              </LazyPage>
            }
          />
          <Route
            path="conversations/:conversationId"
            element={
              <LazyPage>
                <ConversationDetailPage />
              </LazyPage>
            }
          />
          <Route
            path="projects"
            element={
              <LazyPage>
                <ProjectsPage />
              </LazyPage>
            }
          />
          <Route
            path="projects/:projectId"
            element={<LazyPage><ProjectWorkspacePage /></LazyPage>}
          />
          <Route
            path="api-keys"
            element={
              <LazyPage>
                <ApiKeysPage />
              </LazyPage>
            }
          />
          <Route
            path="github/callback"
            element={
              <LazyPage>
                <GitHubCallbackPage />
              </LazyPage>
            }
          />
          <Route
            path="*"
            element={
              <LazyPage>
                <NotFoundPage />
              </LazyPage>
            }
          />
        </Route>
      </Routes>
    </TaskStoreProvider>
  )
}
