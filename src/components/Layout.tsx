import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { appConfig } from '../config'
import { useAuth } from '../store/AuthContext'
import { useTaskStore } from '../store/TaskStore'
import { Notice } from './StateViews'

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/tasks/new', label: 'New task', end: false },
  { to: '/projects', label: 'Projects', end: false },
  { to: '/api-keys', label: 'API keys', end: false },
] as const

export function Layout() {
  const { loadError, dismissLoadError, refresh } = useTaskStore()
  const { signOut } = useAuth()
  const { pathname } = useLocation()
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [pathname])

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

  async function handleRetry() {
    setRetrying(true)
    try {
      await refresh()
    } catch {
      // The store exposes the failure through loadError.
    } finally {
      setRetrying(false)
    }
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      <header className="app-header">
        <div className="header-inner">
          <NavLink to="/" className="brand" aria-label={`${appConfig.appName} home`}>
            <span className="brand-mark" aria-hidden="true">
              OA
            </span>
            <span className="brand-name">{appConfig.appName}</span>
          </NavLink>

          <nav className="main-nav" aria-label="Main">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  isActive ? 'nav-link nav-link-active' : 'nav-link'
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <button
            type="button"
            className="button ghost signout-button"
            onClick={() => void handleSignOut()}
            disabled={signingOut}
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      <main id="main-content" className="app-main" tabIndex={-1}>
        {loadError ? (
          <Notice tone="danger" title="Could not refresh your workspace">
            <p>{loadError}</p>
            <div className="button-row">
              <button
                type="button"
                className="button secondary small"
                onClick={() => void handleRetry()}
                disabled={retrying}
              >
                {retrying ? 'Retrying…' : 'Try again'}
              </button>
              <button
                type="button"
                className="button ghost small"
                onClick={dismissLoadError}
              >
                Dismiss
              </button>
            </div>
          </Notice>
        ) : null}

        {signOutError ? (
          <Notice tone="danger" title="Could not sign out">
            <p>{signOutError}</p>
            <div className="button-row">
              <button
                type="button"
                className="button ghost small"
                onClick={() => setSignOutError(null)}
              >
                Dismiss
              </button>
            </div>
          </Notice>
        ) : null}

        <Outlet />
      </main>

      <footer className="app-footer">
        <p>{appConfig.appName} · private single-user hub</p>
        <p className="muted small">
          Synced through your private server. Remote execution is not connected yet.
        </p>
      </footer>
    </div>
  )
}
