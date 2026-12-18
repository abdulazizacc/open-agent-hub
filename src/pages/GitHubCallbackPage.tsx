import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ApiError, api } from '../api/client'
import { Notice, PageLoading } from '../components/StateViews'

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export default function GitHubCallbackPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [phase, setPhase] = useState<'install' | 'complete'>('install')
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true

    const params = new URLSearchParams(location.search)
    const githubError = params.get('error')
    const installationId = params.get('installation_id') ?? ''
    const code = params.get('code') ?? ''
    const state = params.get('state') ?? ''

    if (githubError) {
      setError(
        githubError === 'access_denied'
          ? 'GitHub authorization was cancelled or denied. Start again from Projects.'
          : 'GitHub authorization failed. Start again from Projects.',
      )
      return
    }

    if (installationId) {
      if (!state) {
        setError(
          'GitHub did not return a valid connection request. Start again from Projects.',
        )
        return
      }
      setPhase('install')
      api
        .completeGitHubInstall({ installationId, state })
        .then(({ authorizeUrl }) => {
          window.location.assign(authorizeUrl)
        })
        .catch((caught: unknown) => {
          setError(
            errorMessage(
              caught,
              'Could not continue the GitHub connection. Start again from Projects.',
            ),
          )
        })
      return
    }

    if (code) {
      if (!state) {
        setError(
          'GitHub did not return a valid connection request. Start again from Projects.',
        )
        return
      }
      setPhase('complete')
      api
        .completeGitHubConnect({ code, state })
        .then(() => {
          navigate('/projects', {
            replace: true,
            state: {
              githubNotice: 'GitHub connected. Choose repositories to add as projects.',
            },
          })
        })
        .catch((caught: unknown) => {
          setError(
            errorMessage(
              caught,
              'Could not finish the GitHub connection. Start again from Projects.',
            ),
          )
        })
      return
    }

    setError(
      'GitHub did not return the information needed to connect. Start again from Projects.',
    )
  }, [location.search, navigate])

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">GitHub</p>
          <h1>Connect GitHub</h1>
        </div>
      </header>

      <section className="card github-callback-card" aria-live="polite">
        {error ? (
          <>
            <Notice tone="danger" title="GitHub connection error">
              <p>{error}</p>
            </Notice>
            <div className="button-row">
              <Link className="button primary" to="/projects">
                Back to projects
              </Link>
            </div>
          </>
        ) : (
          <PageLoading
            label={
              phase === 'install'
                ? 'Preparing GitHub authorization'
                : 'Completing GitHub connection'
            }
          />
        )}
      </section>
    </div>
  )
}
