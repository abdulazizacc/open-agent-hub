import { useState, type FormEvent } from 'react'
import { Notice } from '../components/StateViews'
import { appConfig } from '../config'
import { useAuth } from '../store/AuthContext'

export default function LoginPage() {
  const { notice, signIn, retrySessionCheck } = useAuth()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!password) {
      setError('Enter your password.')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await signIn(password)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not sign in.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="auth-shell">
      <main id="main-content" className="auth-main">
        <div className="card auth-card">
          <div className="auth-brand">
            <span className="brand-mark" aria-hidden="true">
              OA
            </span>
            <span className="brand-name">{appConfig.appName}</span>
          </div>

          <div>
            <p className="eyebrow">Private workspace</p>
            <h1>Sign in</h1>
            <p className="page-lede">
              This is a single-user hub for your own repositories. Sign in to view or change
              projects and tasks.
            </p>
          </div>

          {notice ? (
            <Notice tone="warning" title="Session check">
              <p>{notice}</p>
              <div className="button-row">
                <button
                  type="button"
                  className="button secondary small"
                  onClick={retrySessionCheck}
                >
                  Check connection again
                </button>
              </div>
            </Notice>
          ) : null}

          {error ? (
            <Notice tone="danger" title="Sign-in failed">
              <p>{error}</p>
            </Notice>
          ) : null}

          <form className="form" onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label htmlFor="signin-password">Password</label>
              <input
                id="signin-password"
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value)
                  setError(null)
                }}
                autoComplete="current-password"
                autoFocus
                maxLength={1024}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'signin-password-error' : 'signin-password-hint'}
                required
              />
              <p id="signin-password-hint" className="hint">
                Use the password configured for this hub. There is no public sign-up.
              </p>
              {error ? (
                <p id="signin-password-error" className="field-error">
                  {error}
                </p>
              ) : null}
            </div>

            <div className="form-actions">
              <button type="submit" className="button primary" disabled={submitting}>
                {submitting ? 'Signing in…' : 'Sign in'}
              </button>
            </div>
          </form>

          <p className="hint">
            Sessions use an HttpOnly cookie. No authentication token is stored in localStorage.
          </p>
        </div>
      </main>
    </div>
  )
}
