import { GitHubProviderError } from '../github-provider.mjs'
import { ExecutionRunnerError } from '../execution-runner.mjs'
import { GroqServiceError } from '../groq.mjs'
import {
  HttpError,
  executionNotConfigured,
  githubNotConfigured,
  githubNotConnected,
} from './errors.mjs'
import { decodeSegment } from './util.mjs'

export function json(status, body, headers = {}) {
  return { status, body, headers }
}

export function createRequestContext(deps, req) {
  const { store } = deps

  function header(name) {
    return req.header(name)
  }

  function assertAllowedOrigin() {
    const origin = header('origin')
    if (typeof origin !== 'string' || !origin || origin !== req.expectedOrigin) {
      throw new HttpError(403, 'origin_rejected', 'Request origin is not allowed.')
    }
  }

  function assertCsrf(session) {
    const token = header('x-csrf-token')
    if (typeof token !== 'string' || !deps.crypto.safeEqualText(token, session.csrfToken)) {
      throw new HttpError(
        403,
        'csrf_failed',
        'Security check failed. Refresh the page and try again.',
      )
    }
  }

  function assertJsonContentType() {
    const contentType = header('content-type')
    const normalized =
      typeof contentType === 'string' ? contentType.split(';')[0].trim().toLowerCase() : ''
    if (normalized !== 'application/json') {
      throw new HttpError(
        415,
        'unsupported_media_type',
        'Requests with a body must use application/json.',
      )
    }
  }

  async function readJsonBody(limit = deps.maxBodyBytes) {
    assertJsonContentType()
    return req.readJson(limit)
  }

  function requireGithubProvider() {
    if (!deps.githubProvider) throw githubNotConfigured()
    return deps.githubProvider
  }

  async function requireGitHubConnection(message) {
    const connection = await store.getGitHubConnection()
    if (!connection) throw githubNotConnected(message)
    return connection
  }

  function requireExecutionStore() {
    if (!deps.executionStore) throw executionNotConfigured()
    return deps.executionStore
  }

  function throwGitHubError(error) {
    if (!(error instanceof GitHubProviderError)) throw error
    try {
      deps.logger.error('[open-agent-hub] github request failed', error.code)
    } catch {
      // Logging must never expose credentials or crash the request.
    }
    if (error.code === 'installation_not_authorized') {
      throw new HttpError(
        403,
        'github_installation_not_authorized',
        'That GitHub installation is not available to the authorized GitHub account. Choose the installation and try again.',
      )
    }
    if (error.code === 'installation_unavailable') {
      throw new HttpError(
        409,
        'github_installation_unavailable',
        'The GitHub App installation is no longer available. Disconnect GitHub and connect it again.',
      )
    }
    if (error.code === 'oauth_exchange_failed') {
      throw new HttpError(
        400,
        'github_authorization_failed',
        'GitHub authorization could not be completed. Start the connection flow again.',
      )
    }
    if (error.code === 'github_too_many_repositories') {
      throw new HttpError(
        422,
        'github_too_many_repositories',
        'This GitHub App installation has too many repositories to list. Limit the installation to fewer repositories on GitHub.',
      )
    }
    if (error.code === 'github_app_key_invalid') {
      throw new HttpError(
        503,
        'github_not_configured',
        'GitHub integration is not configured correctly on the server.',
      )
    }
    throw new HttpError(
      502,
      'github_unavailable',
      'GitHub could not complete the request. Try again.',
    )
  }

  function runnerErrorToHttpError(error) {
    if (error instanceof ExecutionRunnerError) {
      return new HttpError(error.status, error.code, error.message)
    }
    throw error
  }

  function groqErrorToHttpError(error) {
    if (error instanceof GroqServiceError) {
      return new HttpError(error.status, error.code, error.message, error.fields, error.headers)
    }
    throw error
  }

  function githubCallbackUrl() {
    return `${req.expectedOrigin}/github/callback`
  }

  return {
    deps,
    store,
    req,
    now: deps.now,
    json,
    decodeSegment,
    assertAllowedOrigin,
    assertCsrf,
    assertJsonContentType,
    readJsonBody,
    requireGithubProvider,
    requireGitHubConnection,
    requireExecutionStore,
    throwGitHubError,
    runnerErrorToHttpError,
    groqErrorToHttpError,
    githubCallbackUrl,
  }
}
