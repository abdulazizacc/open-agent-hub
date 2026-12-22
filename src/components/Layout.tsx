import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { appConfig } from '../config'
import { useAuth } from '../store/AuthContext'
import { useTaskStore } from '../store/TaskStore'
import { MenuIcon, PlusIcon } from './Icons'
import { Sidebar } from './Sidebar'
import { Notice } from './StateViews'

const SIDEBAR_PREFERENCE_KEY = 'open-agent-hub:sidebar-collapsed'

function readSidebarPreference(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_PREFERENCE_KEY) === '1'
  } catch {
    return false
  }
}

export function Layout() {
  const { loadError, dismissLoadError, refresh } = useTaskStore()
  const { signOut } = useAuth()
  const { pathname } = useLocation()
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [collapsed, setCollapsed] = useState(readSidebarPreference)
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    setMobileOpen(false)
  }, [pathname])

  useEffect(() => {
    if (!mobileOpen) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setMobileOpen(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [mobileOpen])

  function toggleCollapsed() {
    setCollapsed((current) => {
      const next = !current
      try {
        window.localStorage.setItem(SIDEBAR_PREFERENCE_KEY, next ? '1' : '0')
      } catch {
        // The layout preference is optional; ignore storage failures.
      }
      return next
    })
  }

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
    <div className={`workspace-shell${collapsed ? ' workspace-collapsed' : ''}`}>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      <Sidebar
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        signingOut={signingOut}
        onCloseMobile={() => setMobileOpen(false)}
        onToggleCollapsed={toggleCollapsed}
        onSignOut={() => void handleSignOut()}
      />

      {mobileOpen ? (
        <button
          type="button"
          className="sidebar-overlay"
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
        />
      ) : null}

      <div className="workspace-main">
        <header className="mobile-topbar">
          <button
            type="button"
            className="icon-button"
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
            aria-controls="app-sidebar"
            onClick={() => setMobileOpen(true)}
          >
            <MenuIcon />
          </button>
          <NavLink to="/" className="brand mobile-brand" aria-label={`${appConfig.appName} home`}>
            <span className="brand-mark" aria-hidden="true">
              OA
            </span>
            <span className="brand-name">{appConfig.appName}</span>
          </NavLink>
          <Link
            to="/tasks/new"
            className="button primary small mobile-new-task"
            aria-label="New task"
          >
            <PlusIcon width={17} height={17} />
            <span>New task</span>
          </Link>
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
      </div>
    </div>
  )
}
