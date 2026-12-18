import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ApiError, api } from '../api/client'
import { useTaskStore } from '../store/TaskStore'
import type { GitHubRepository, GitHubStatus } from '../types'
import { EmptyState, Notice, PageLoading } from './StateViews'

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error && error.message) return error.message
  return fallback
}

function visibilityLabel(visibility: GitHubRepository['visibility']): string {
  if (visibility === 'private') return 'Private'
  if (visibility === 'internal') return 'Internal'
  return 'Public'
}

export function GitHubProjectsPanel() {
  const { addGitHubProjects } = useTaskStore()
  const location = useLocation()
  const navigate = useNavigate()
  const initialNotice = (location.state as { githubNotice?: unknown } | null)
    ?.githubNotice
  const [notice, setNotice] = useState<string | null>(
    typeof initialNotice === 'string' && initialNotice ? initialNotice : null,
  )
  const clearedInitialNotice = useRef(false)

  const [status, setStatus] = useState<GitHubStatus | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [repositories, setRepositories] = useState<GitHubRepository[]>([])
  const [repositoriesLoading, setRepositoriesLoading] = useState(false)
  const [repositoriesError, setRepositoriesError] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [disconnectError, setDisconnectError] = useState<string | null>(null)
  const repositoriesRequest = useRef(0)

  useEffect(() => {
    if (
      typeof initialNotice === 'string' &&
      initialNotice &&
      !clearedInitialNotice.current
    ) {
      clearedInitialNotice.current = true
      navigate(location.pathname, { replace: true, state: null })
    }
  }, [initialNotice, location.pathname, navigate])

  const loadStatus = useCallback(async () => {
    setStatusLoading(true)
    setStatusError(null)
    try {
      const nextStatus = await api.getGitHubStatus()
      setStatus(nextStatus)
    } catch (error) {
      setStatusError(
        errorMessage(error, 'Could not check the GitHub connection. Try again.'),
      )
    } finally {
      setStatusLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const loadRepositories = useCallback(async () => {
    const requestId = ++repositoriesRequest.current
    setRepositoriesLoading(true)
    setRepositoriesError(null)
    try {
      const nextRepositories = await api.listGitHubRepositories()
      if (requestId !== repositoriesRequest.current) return
      setRepositories(nextRepositories)
      setSelectedIds((current) => {
        const allowed = new Set(
          nextRepositories
            .filter((repository) => !repository.registered)
            .map((repository) => repository.id),
        )
        const next = new Set<number>()
        for (const id of current) {
          if (allowed.has(id)) next.add(id)
        }
        return next
      })
    } catch (error) {
      if (requestId !== repositoriesRequest.current) return
      setRepositories([])
      setSelectedIds(new Set())
      setRepositoriesError(
        errorMessage(error, 'Could not load repositories from GitHub. Try again.'),
      )
    } finally {
      if (requestId === repositoriesRequest.current) {
        setRepositoriesLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (status?.configured && status.connected) {
      void loadRepositories()
      return
    }
    repositoriesRequest.current += 1
    setRepositories([])
    setRepositoriesLoading(false)
    setRepositoriesError(null)
    setSelectedIds(new Set())
  }, [status?.configured, status?.connected, loadRepositories])

  async function handleConnect() {
    setConnecting(true)
    setConnectError(null)
    setNotice(null)
    try {
      const result = await api.startGitHubConnect()
      const targetUrl = result.authorizeUrl ?? result.installUrl
      if (!targetUrl) {
        setConnecting(false)
        setConnectError('Could not start the GitHub connection.')
        return
      }
      window.location.assign(targetUrl)
    } catch (error) {
      setConnecting(false)
      setConnectError(errorMessage(error, 'Could not start the GitHub connection.'))
    }
  }

  function toggleRepository(repositoryId: number) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(repositoryId)) next.delete(repositoryId)
      else next.add(repositoryId)
      return next
    })
  }

  async function handleAddSelected() {
    if (selectedIds.size === 0) return
    setAdding(true)
    setAddError(null)
    setNotice(null)
    try {
      const created = await addGitHubProjects(Array.from(selectedIds))
      setNotice(
        `Added ${created.length} ${created.length === 1 ? 'project' : 'projects'} from GitHub.`,
      )
      setSelectedIds(new Set())
      await loadRepositories()
    } catch (error) {
      setAddError(errorMessage(error, 'The selected repositories could not be added.'))
      await loadRepositories()
    } finally {
      setAdding(false)
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true)
    setDisconnectError(null)
    setNotice(null)
    try {
      await api.disconnectGitHub()
      setStatus((current) => ({
        configured: current?.configured ?? true,
        connected: false,
      }))
      setRepositories([])
      setSelectedIds(new Set())
      setConfirmingDisconnect(false)
      setConnectError(null)
      setAddError(null)
      setNotice('GitHub disconnected. Your registered projects were kept.')
    } catch (error) {
      setConfirmingDisconnect(false)
      setDisconnectError(errorMessage(error, 'Could not disconnect GitHub.'))
    } finally {
      setDisconnecting(false)
    }
  }

  const selectedCount = selectedIds.size

  return (
    <section className="section" aria-labelledby="github-projects-heading">
      <div className="section-header">
        <div>
          <h2 id="github-projects-heading">GitHub repositories</h2>
          <p className="section-note">
            Connect GitHub to choose from repositories your GitHub App can access. Only repositories
            you explicitly add become projects.
          </p>
        </div>
        {status ? (
          <span
            className={`status-badge ${
              status.connected ? 'status-success' : 'status-neutral'
            }`}
          >
            {status.configured
              ? status.connected
                ? 'Connected'
                : 'Not connected'
              : 'Not configured'}
          </span>
        ) : null}
      </div>

      {notice ? (
        <Notice tone="success" title="GitHub">
          <p>{notice}</p>
        </Notice>
      ) : null}

      <div className="card github-card">
        {statusLoading ? (
          <PageLoading label="Checking GitHub connection" />
        ) : statusError ? (
          <Notice tone="danger" title="GitHub connection error">
            <p>{statusError}</p>
            <div className="button-row">
              <button
                type="button"
                className="button secondary small"
                onClick={() => void loadStatus()}
              >
                Try again
              </button>
            </div>
          </Notice>
        ) : !status || !status.configured ? (
          <div className="github-state">
            <div>
              <h3>GitHub not configured</h3>
              <p className="hint">
                GitHub integration is not configured on this server. Add the GitHub App environment
                variables and server-side secrets described in the README. Manual project
                registration below still works.
              </p>
            </div>
          </div>
        ) : !status.connected ? (
          <div className="github-state">
            <div>
              <h3>GitHub not connected</h3>
              <p className="hint">
                You will choose repositories on GitHub, then authorize the GitHub App. Nothing is
                added automatically.
              </p>
            </div>
            {connectError ? (
              <Notice tone="danger" title="GitHub connection error">
                <p>{connectError}</p>
              </Notice>
            ) : null}
            <div className="button-row">
              <button
                type="button"
                className="button primary"
                onClick={() => void handleConnect()}
                disabled={connecting}
              >
                {connecting ? 'Connecting…' : 'Connect GitHub'}
              </button>
            </div>
          </div>
        ) : (
          <div className="github-connected">
            <div className="github-connection-summary">
              <div>
                <p className="github-account">
                  Connected as <strong>{status.connection?.accountLogin}</strong>
                  {status.connection?.accountType
                    ? ` (${status.connection.accountType})`
                    : ''}
                </p>
                <p className="hint">
                  Repositories come directly from GitHub. Installation tokens stay on the server and
                  are never sent to the browser.
                </p>
              </div>
              <div className="button-row">
                <button
                  type="button"
                  className="button secondary small"
                  onClick={() => void loadRepositories()}
                  disabled={repositoriesLoading}
                >
                  {repositoriesLoading ? 'Refreshing…' : 'Refresh repositories'}
                </button>
                <button
                  type="button"
                  className="button ghost small danger-text"
                  onClick={() => {
                    setDisconnectError(null)
                    setConfirmingDisconnect(true)
                  }}
                  disabled={disconnecting}
                >
                  Disconnect GitHub
                </button>
              </div>
            </div>

            {confirmingDisconnect ? (
              <div
                className="inline-confirm"
                role="alertdialog"
                aria-label="Disconnect GitHub"
              >
                <p>
                  Disconnect GitHub? Existing projects are kept, and GitHub tokens are discarded.
                </p>
                <div className="button-row">
                  <button
                    type="button"
                    className="button danger"
                    onClick={() => void handleDisconnect()}
                    disabled={disconnecting}
                  >
                    {disconnecting ? 'Disconnecting…' : 'Disconnect GitHub'}
                  </button>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => setConfirmingDisconnect(false)}
                    disabled={disconnecting}
                  >
                    Keep connected
                  </button>
                </div>
              </div>
            ) : null}

            {disconnectError ? (
              <Notice tone="danger" title="GitHub still connected">
                <p>{disconnectError}</p>
              </Notice>
            ) : null}

            {repositoriesLoading ? (
              <PageLoading label="Loading repositories" />
            ) : repositoriesError ? (
              <Notice tone="danger" title="GitHub connection error">
                <p>{repositoriesError}</p>
                <div className="button-row">
                  <button
                    type="button"
                    className="button secondary small"
                    onClick={() => void loadRepositories()}
                  >
                    Try again
                  </button>
                </div>
              </Notice>
            ) : repositories.length === 0 ? (
              <EmptyState
                title="No repositories available"
                description="This GitHub App installation has no repositories available to the connected account. Grant the App access to at least one repository on GitHub, then refresh."
                action={
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => void loadRepositories()}
                  >
                    Refresh repositories
                  </button>
                }
              />
            ) : (
              <div className="github-repositories">
                {addError ? (
                  <Notice tone="danger" title="Repositories not added">
                    <p>{addError}</p>
                  </Notice>
                ) : null}
                <div className="github-repo-list">
                  {repositories.map((repository) => {
                    const checked = selectedIds.has(repository.id)
                    return (
                      <label
                        key={repository.id}
                        className={`github-repo${
                          repository.registered ? ' github-repo-registered' : ''
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={repository.registered || adding}
                          onChange={() => toggleRepository(repository.id)}
                        />
                        <span className="github-repo-body">
                          <span className="text-link github-repo-name">
                            {repository.fullName}
                          </span>
                          <span className="github-repo-meta">
                            <span
                              className={`badge github-visibility-${repository.visibility}`}
                            >
                              {visibilityLabel(repository.visibility)}
                            </span>
                            <span className="badge">Owner: {repository.owner}</span>
                            <span className="badge">
                              Default branch: {repository.defaultBranch}
                            </span>
                            {repository.registered ? (
                              <span className="badge github-registered-badge">
                                Already registered
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </label>
                    )
                  })}
                </div>
                <div className="form-actions github-actions">
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => void handleAddSelected()}
                    disabled={adding || selectedCount === 0}
                  >
                    {adding
                      ? 'Adding…'
                      : `Add selected ${selectedCount === 1 ? 'repository' : 'repositories'}`}
                  </button>
                  <span className="hint" role="status">
                    {selectedCount > 0
                      ? `${selectedCount} selected`
                      : 'Select one or more repositories to add as projects.'}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
