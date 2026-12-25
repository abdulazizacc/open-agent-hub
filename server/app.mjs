import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import {
  GitHubProviderError,
  createGitHubPkcePair,
  createGitHubStateToken,
  githubRepositoryToProjectCandidate,
} from './github-provider.mjs'
import {
  appendTaskLog,
  cancelTaskRows,
  deleteAllGitHubOAuthStates,
  deleteConversationRows,
  deleteExpiredGitHubOAuthStates,
  deleteExpiredSessions,
  deleteGitHubConnection,
  deleteProjectRows,
  deleteSession,
  deleteTaskRows,
  conversationHasActiveTask,
  getAgentConfig,
  getGitHubConnection,
  getProject,
  getSession,
  getTask,
  insertGitHubOAuthState,
  insertProjectRows,
  insertSession,
  insertTaskRows,
  listConversations,
  listExecutionRuns,
  getExecutionRun,
  getConversation,
  insertConversation,
  listConversationMessages,
  insertConversationMessage,
  migrateConversations,
  updateConversationRows,
  listProjects,
  listTasks,
  openDatabase,
  projectHasTasks,
  saveGitHubConnection,
  setAgentConfig,
  takeGitHubOAuthState,
  updateProjectRows,
  withTransaction,
  createExecutionStore,
  deleteAgentModel,
  getAgentModel,
  getAgentModelByProviderModel,
  getAgentRouting,
  getModelCredential,
  insertAgentModel,
  insertModelCredential,
  listAgentModels,
  listModelCredentials,
  setAgentModelValidation,
  setAgentRouting,
  setModelCredentialValidation,
  updateAgentModel,
  updateModelCredential,
} from './db.mjs'
import { importLegacyData } from './migration.mjs'
import {
  applyExecutionCallback,
  claimNextModelAttempt,
  createExecutionGithubAdapter,
  ExecutionRunnerError,
  getRunnerContext,
  recordRunnerCatalogPreflight,
  getRunnerTargetToken,
  startTaskRun,
  syncTaskRun,
} from './execution-runner.mjs'
import { resolveRunnerConfig } from './repository-policy.mjs'
import {
  SESSION_COOKIE_NAME,
  assertValidPasswordHash,
  createRateLimiter,
  createSessionCredentials,
  hashSessionToken,
  parseCookies,
  safeEqualText,
  verifyPassword,
} from './security.mjs'
import {
  hasErrors,
  hasOnlyKeys,
  isRecord,
  validateAgentModelBody,
  validateAgentRoutingBody,
  validateAgentRoutingBudget,
  validateModelCredentialBody,
  validateModelDiscoverBody,
  validateModelKeyBody,
  validateModelTestBody,
  validateProjectCreate,
  validateProjectFields,
  validateProjectUpdate,
  validateTaskCreate,
  validateTaskUpdate,
} from './validation.mjs'
import { listModelKeyStatuses, saveModelKey } from './model-key.mjs'
import { listModelProviders } from './model-providers.mjs'
import {
  applyModelPatch,
  buildCredentialRecord,
  buildModelPoolStatus,
  buildModelRecord,
  mergeAgentRouting,
  planCredentialSlot,
  publicAgentModel,
  publicAgentRouting,
  publicModelCredential,
  runModelConnectionCheck,
  runModelDiscovery,
  saveCredentialSecretToProjects,
  syncModelPoolCatalogAfterCredentialSave,
} from './model-pool.mjs'
import {
  GroqServiceError,
  improveRequest,
  MAX_IMPROVE_BODY_BYTES,
  MAX_TRANSCRIBE_BODY_BYTES,
  resolveGroqConfig,
  transcribeAudio,
} from './groq.mjs'

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_LOGIN_RATE_LIMIT = { windowMs: 15 * 60 * 1000, max: 8 }
const DEFAULT_TASK_RATE_LIMIT = { windowMs: 60 * 1000, max: 30 }
const DEFAULT_GROQ_RATE_LIMIT = { windowMs: 60 * 1000, max: 20 }
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024
const GITHUB_STATE_TTL_MS = 10 * 60 * 1000
const MAX_GITHUB_REPO_SELECTION = 50
const GITHUB_INSTALLATION_ID_PATTERN = /^\d{1,30}$/

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

class HttpError extends Error {
  constructor(status, code, message, fields, headers = {}) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.fields = fields
    this.headers = headers
  }
}

function createId(prefix) {
  return `${prefix}_${randomUUID()}`
}

function slugifyPrompt(prompt, maxLength = 32) {
  const firstLine = prompt.split('\n')[0] ?? ''
  const slug = firstLine
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '')
  return slug || 'task'
}

function makeBranchName(prompt, suffix) {
  return `agent/${slugifyPrompt(prompt)}-${suffix}`
}

function isCancellableStatus(status) {
  return status === 'queued' || status === 'running' || status === 'needs_approval'
}

export function createHubApp(options = {}) {
  if (!options.passwordHash) {
    throw new Error('HUB_PASSWORD_HASH is required to start the server.')
  }
  assertValidPasswordHash(options.passwordHash)

  const db = openDatabase(options.dbPath ?? ':memory:')
  const now = options.now ?? (() => Date.now())
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS
  const cookieSecure = Boolean(options.cookieSecure)
  const trustProxy = Boolean(options.trustProxy)
  const publicOrigin = options.publicOrigin ?? null
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const staticDir =
    options.staticDir === undefined ? resolve(process.cwd(), 'dist') : options.staticDir
  const logger = options.logger ?? console
  const passwordHash = options.passwordHash
  const githubProvider = options.githubProvider ?? null
  const executionStore = options.executionStore ?? createExecutionStore(db)
  const modelFetch = options.modelFetch ?? globalThis.fetch
  const modelBaseUrl =
    options.modelBaseUrl ??
    (typeof process.env.HUB_MODEL_API_BASE_URL === 'string'
      ? process.env.HUB_MODEL_API_BASE_URL.trim()
      : '')
  const executionCallbackSecret = options.executionCallbackSecret ?? null
  const envRunnerSecret =
    typeof process.env.HUB_EXECUTION_RUNNER_SECRET === 'string' &&
    process.env.HUB_EXECUTION_RUNNER_SECRET.trim()
      ? process.env.HUB_EXECUTION_RUNNER_SECRET.trim()
      : null
  const executionRunnerSecret =
    (typeof options.executionRunnerSecret === 'string' && options.executionRunnerSecret
      ? options.executionRunnerSecret
      : null) ??
    envRunnerSecret
  const runnerConfig = resolveRunnerConfig({
    repository:
      options.runnerRepository ??
      (typeof process.env.HUB_RUNNER_REPOSITORY === 'string' &&
      process.env.HUB_RUNNER_REPOSITORY.trim()
        ? process.env.HUB_RUNNER_REPOSITORY.trim()
        : undefined),
    ref:
      options.runnerRef ??
      (typeof process.env.HUB_RUNNER_REF === 'string' && process.env.HUB_RUNNER_REF.trim()
        ? process.env.HUB_RUNNER_REF.trim()
        : undefined),
  })
  const githubActions =
    options.githubActions ??
    (githubProvider
      ? createExecutionGithubAdapter(githubProvider, {
          runnerRepository: runnerConfig.repository,
          runnerRef: runnerConfig.ref,
        })
      : null)

  const groqOptions = {}
  if (options.groqApiKey !== undefined) groqOptions.apiKey = options.groqApiKey
  if (options.groqBaseUrl !== undefined) groqOptions.baseUrl = options.groqBaseUrl
  if (options.groqTextModel !== undefined) groqOptions.textModel = options.groqTextModel
  if (options.groqTranscribeModel !== undefined) {
    groqOptions.transcribeModel = options.groqTranscribeModel
  }
  if (options.groqFetch !== undefined) groqOptions.fetchImpl = options.groqFetch
  if (options.groqImproveTimeoutMs !== undefined) {
    groqOptions.improveTimeoutMs = options.groqImproveTimeoutMs
  }
  if (options.groqTranscribeTimeoutMs !== undefined) {
    groqOptions.transcribeTimeoutMs = options.groqTranscribeTimeoutMs
  }
  const groq = resolveGroqConfig(groqOptions, process.env)

  const loginLimiter = createRateLimiter({
    ...DEFAULT_LOGIN_RATE_LIMIT,
    ...(options.loginRateLimit ?? {}),
    now,
  })
  const taskLimiter = createRateLimiter({
    ...DEFAULT_TASK_RATE_LIMIT,
    ...(options.taskRateLimit ?? {}),
    now,
  })
  const groqLimiter = createRateLimiter({
    ...DEFAULT_GROQ_RATE_LIMIT,
    ...(options.groqRateLimit ?? {}),
    now,
  })

  function expectedOrigin(req) {
    if (publicOrigin) return publicOrigin.replace(/\/+$/, '')
    let proto = 'http'
    if (trustProxy && typeof req.headers['x-forwarded-proto'] === 'string') {
      proto = req.headers['x-forwarded-proto'].split(',')[0].trim() || 'http'
    }
    return `${proto}://${req.headers.host ?? 'localhost'}`
  }

  function clientIp(req) {
    if (trustProxy && typeof req.headers['x-forwarded-for'] === 'string') {
      const first = req.headers['x-forwarded-for'].split(',')[0].trim()
      if (first) return first
    }
    return req.socket.remoteAddress ?? 'unknown'
  }

  function setBaseHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY)
  }

  function sendJson(res, status, payload, extraHeaders = {}) {
    const body = JSON.stringify(payload)
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      ...extraHeaders,
    })
    res.end(body)
  }

  function sendPlain(res, status, message) {
    const body = `${message}\n`
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    })
    res.end(body)
  }

  function methodNotAllowed(res, allowed) {
    res.setHeader('Allow', allowed.join(', '))
    sendJson(res, 405, {
      error: { code: 'method_not_allowed', message: 'Method not allowed.' },
    })
  }

  function sessionCookie(token) {
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${Math.floor(sessionTtlMs / 1000)}`,
    ]
    if (cookieSecure) parts.push('Secure')
    return parts.join('; ')
  }

  function clearSessionCookie() {
    const parts = [
      `${SESSION_COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      'Max-Age=0',
      'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    ]
    if (cookieSecure) parts.push('Secure')
    return parts.join('; ')
  }

  function getAuth(req) {
    const cookies = parseCookies(req.headers.cookie)
    const token = cookies[SESSION_COOKIE_NAME]
    if (!token) return null
    const session = getSession(db, hashSessionToken(token))
    if (!session) return null
    if (session.expiresAt <= now()) {
      deleteSession(db, session.tokenHash)
      return null
    }
    return session
  }

  function requireAuth(req) {
    const session = getAuth(req)
    if (!session) {
      throw new HttpError(401, 'authentication_required', 'Sign in to continue.')
    }
    return session
  }

  function assertAllowedOrigin(req) {
    const origin = req.headers.origin
    if (typeof origin !== 'string' || !origin || origin !== expectedOrigin(req)) {
      throw new HttpError(403, 'origin_rejected', 'Request origin is not allowed.')
    }
  }

  function assertCsrf(req, session) {
    const token = req.headers['x-csrf-token']
    if (typeof token !== 'string' || !safeEqualText(token, session.csrfToken)) {
      throw new HttpError(
        403,
        'csrf_failed',
        'Security check failed. Refresh the page and try again.',
      )
    }
  }

  function assertJsonContentType(req) {
    const contentType = req.headers['content-type']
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

  async function readJsonBody(req, limit = maxBodyBytes) {
    const declaredLength = req.headers['content-length']
    if (declaredLength && Number(declaredLength) > limit) {
      throw new HttpError(413, 'payload_too_large', 'Request body is too large.')
    }
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > limit) {
        throw new HttpError(413, 'payload_too_large', 'Request body is too large.')
      }
      chunks.push(chunk)
    }
    if (size === 0) {
      throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.')
    }
    let parsed
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.')
    }
    return parsed
  }

  function enforceRateLimit(limiter, key, res) {
    const result = limiter.check(key)
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds))
      throw new HttpError(
        429,
        'rate_limited',
        `Too many attempts. Try again in ${result.retryAfterSeconds} seconds.`,
      )
    }
  }

  function decodeSegment(value) {
    try {
      return decodeURIComponent(value)
    } catch {
      throw new HttpError(400, 'invalid_path', 'The request path is invalid.')
    }
  }

  function projectNotFound() {
    return new HttpError(404, 'project_not_found', 'Project not found.')
  }

  function taskNotFound() {
    return new HttpError(404, 'task_not_found', 'Task not found.')
  }

  function buildConversationMessages(db, conversationId) {
    return listConversationMessages(db, conversationId).map((message) => {
      const task = message.taskId ? getTask(db, message.taskId) : null
      let run = message.executionRunId ? getExecutionRun(db, message.executionRunId) : null
      if (!run && task) {
        const runs = listExecutionRuns(db, task.id)
        run = runs.length > 0 ? runs[runs.length - 1] : null
      }
      return { ...message, task, run }
    })
  }

  function runnerErrorToHttpError(error) {
    if (error instanceof ExecutionRunnerError) {
      return new HttpError(error.status, error.code, error.message)
    }
    throw error
  }

  function groqErrorToHttpError(error) {
    if (error instanceof GroqServiceError) {
      return new HttpError(
        error.status,
        error.code,
        error.message,
        error.fields,
        error.headers,
      )
    }
    throw error
  }

  function githubCallbackUrl(req) {
    return `${expectedOrigin(req)}/github/callback`
  }

  function publicGitHubConnection(connection) {
    return {
      accountLogin: connection.accountLogin,
      accountType: connection.accountType,
      connectedAt: connection.connectedAt,
    }
  }

  function throwGitHubError(error) {
    if (!(error instanceof GitHubProviderError)) throw error
    try {
      logger.error('[open-agent-hub] github request failed', error.code)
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

  async function handleLogin(req, res) {
    assertAllowedOrigin(req)
    assertJsonContentType(req)
    const rateKey = `login:${clientIp(req)}`
    enforceRateLimit(loginLimiter, rateKey, res)

    const body = await readJsonBody(req, 16 * 1024)
    if (!isRecord(body) || !hasOnlyKeys(body, ['password'])) {
      throw new HttpError(422, 'validation_failed', 'Enter your password.', {
        password: 'Enter your password.',
      })
    }
    if (typeof body.password !== 'string' || body.password.length === 0) {
      throw new HttpError(422, 'validation_failed', 'Enter your password.', {
        password: 'Enter your password.',
      })
    }
    if (body.password.length > 1024) {
      throw new HttpError(422, 'validation_failed', 'Enter your password.', {
        password: 'Password is too long.',
      })
    }
    if (!(await verifyPassword(body.password, passwordHash))) {
      throw new HttpError(401, 'invalid_credentials', 'Incorrect password.')
    }

    loginLimiter.reset(rateKey)
    deleteExpiredSessions(db, now())

    const existingSession = getAuth(req)
    if (existingSession) deleteSession(db, existingSession.tokenHash)

    const credentials = createSessionCredentials()
    const createdAt = now()
    insertSession(db, {
      tokenHash: credentials.tokenHash,
      csrfToken: credentials.csrfToken,
      createdAt,
      expiresAt: createdAt + sessionTtlMs,
    })

    sendJson(
      res,
      200,
      { authenticated: true, csrfToken: credentials.csrfToken },
      { 'Set-Cookie': sessionCookie(credentials.token) },
    )
  }

  async function handleApi(req, res, pathname, method) {
    if (pathname === '/api/auth/logout') {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      const session = requireAuth(req)
      assertAllowedOrigin(req)
      assertCsrf(req, session)
      deleteSession(db, session.tokenHash)
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() })
      return
    }

    if (pathname === '/api/execution/callback') {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      if (!executionStore) {
        throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
      }
      if (!executionCallbackSecret) {
        throw new HttpError(503, 'execution_not_configured', 'Execution callback secret is not configured on this server.')
      }
      const providedSecret = req.headers['x-execution-callback-secret']
      if (typeof providedSecret !== 'string' || !safeEqualText(providedSecret, executionCallbackSecret)) {
        throw new HttpError(401, 'invalid_execution_secret', 'Invalid execution callback secret.')
      }
      const body = await readJsonBody(req, 64 * 1024)
      let result
      try {
        result = await applyExecutionCallback(executionStore, body)
      } catch (error) {
        throw runnerErrorToHttpError(error)
      }
      sendJson(res, 200, { task: result.task })
      return
    }

    if (
      pathname === '/api/execution/runner/context' ||
      pathname === '/api/execution/runner/token' ||
      pathname === '/api/execution/runner/next-attempt'
      || pathname === '/api/execution/runner/catalog-preflight'
    ) {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      if (!executionStore || !githubActions || !executionRunnerSecret) {
        throw new HttpError(
          503,
          'execution_not_configured',
          'Execution runner is not configured on this server.',
        )
      }
      const providedSecret = req.headers['x-execution-runner-secret']
      if (
        typeof providedSecret !== 'string' ||
        !safeEqualText(providedSecret, executionRunnerSecret)
      ) {
        throw new HttpError(
          401,
          'invalid_execution_runner_secret',
          'Invalid execution runner secret.',
        )
      }
      const body = await readJsonBody(req, 64 * 1024)
      const runnerRequestConfig = {
        runnerRepository: runnerConfig.repository,
        runnerRef: runnerConfig.ref,
      }
      let result
      try {
        result =
          pathname === '/api/execution/runner/context'
            ? await getRunnerContext(executionStore, body, runnerRequestConfig)
            : pathname === '/api/execution/runner/next-attempt'
              ? await claimNextModelAttempt(executionStore, body)
              : pathname === '/api/execution/runner/catalog-preflight'
                ? await recordRunnerCatalogPreflight(executionStore, body)
              : await getRunnerTargetToken(
                  executionStore,
                  githubActions,
                  body,
                  runnerRequestConfig,
                )
      } catch (error) {
        throw runnerErrorToHttpError(error)
      }
      sendJson(res, 200, result)
      return
    }

    const session = requireAuth(req)
    const mutating = method !== 'GET' && method !== 'HEAD'
    if (mutating) {
      assertAllowedOrigin(req)
      assertCsrf(req, session)
    }

    if (pathname === '/api/execution/config') {
      if (method !== 'GET') {
        methodNotAllowed(res, ['GET'])
        return
      }
      if (!executionStore) {
        throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
      }
      const configured = Boolean(githubActions && executionCallbackSecret && executionRunnerSecret)
      sendJson(res, 200, { configured })
      return
    }

    const executionRunMatch = pathname.match(/^\/api\/execution\/runs\/([^/]+)$/)
    if (executionRunMatch) {
      if (method !== 'GET') {
        methodNotAllowed(res, ['GET'])
        return
      }
      if (!executionStore) {
        throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
      }
      const runId = decodeSegment(executionRunMatch[1])
      let run = null
      try {
        run = await executionStore.getExecutionRun(runId)
      } catch (error) {
        throw runnerErrorToHttpError(error)
      }
      if (!run) {
        throw new HttpError(404, 'run_not_found', 'Execution run not found.')
      }
      const task = await executionStore.getTask(run.taskId)
      if (!task) throw taskNotFound()
      sendJson(res, 200, { task, run })
      return
    }

    if (pathname === '/api/github/status') {
      if (method !== 'GET') {
        methodNotAllowed(res, ['GET'])
        return
      }
      if (!githubProvider) {
        sendJson(res, 200, { configured: false, connected: false })
        return
      }
      const connection = getGitHubConnection(db)
      if (!connection) {
        sendJson(res, 200, { configured: true, connected: false })
        return
      }
      sendJson(res, 200, {
        configured: true,
        connected: true,
        connection: publicGitHubConnection(connection),
      })
      return
    }

    if (pathname === '/api/github/connect/start') {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      if (!githubProvider) {
        throw new HttpError(
          503,
          'github_not_configured',
          'GitHub integration is not configured on this server.',
        )
      }
      const currentNow = now()
      deleteExpiredGitHubOAuthStates(db, currentNow)
      const redirectUri = githubCallbackUrl(req)
      let activeInstallation = null
      try {
        const installations = await githubProvider.listInstallations()
        const active = installations.filter(
          (installation) => installation.suspendedAt == null,
        )
        if (active.length === 1) activeInstallation = active[0]
      } catch {
        // Fall back to the install flow when GitHub cannot list installations.
        activeInstallation = null
      }

      if (activeInstallation) {
        const pkce = await createGitHubPkcePair()
        const oauthState = createGitHubStateToken()
        insertGitHubOAuthState(db, {
          stateHash: hashSessionToken(oauthState),
          sessionTokenHash: session.tokenHash,
          purpose: 'oauth',
          installationId: activeInstallation.installationId,
          codeVerifier: pkce.verifier,
          redirectUri,
          createdAt: currentNow,
          expiresAt: currentNow + GITHUB_STATE_TTL_MS,
        })
        try {
          const authorizeUrl = githubProvider.buildAuthorizeUrl({
            state: oauthState,
            codeChallenge: pkce.challenge,
            redirectUri,
          })
          sendJson(res, 200, { authorizeUrl })
        } catch (error) {
          throwGitHubError(error)
        }
        return
      }

      const state = createGitHubStateToken()
      insertGitHubOAuthState(db, {
        stateHash: hashSessionToken(state),
        sessionTokenHash: session.tokenHash,
        purpose: 'install',
        installationId: null,
        codeVerifier: null,
        redirectUri,
        createdAt: currentNow,
        expiresAt: currentNow + GITHUB_STATE_TTL_MS,
      })
      try {
        const installUrl = githubProvider.buildInstallUrl({ state })
        sendJson(res, 200, { installUrl })
      } catch (error) {
        throwGitHubError(error)
      }
      return
    }

    if (pathname === '/api/github/connect/install') {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      if (!githubProvider) {
        throw new HttpError(
          503,
          'github_not_configured',
          'GitHub integration is not configured on this server.',
        )
      }
      assertJsonContentType(req)
      const body = await readJsonBody(req, 16 * 1024)
      if (
        !isRecord(body) ||
        !hasOnlyKeys(body, ['installationId', 'state']) ||
        typeof body.installationId !== 'string' ||
        !GITHUB_INSTALLATION_ID_PATTERN.test(body.installationId) ||
        typeof body.state !== 'string' ||
        !body.state ||
        body.state.length > 256
      ) {
        throw new HttpError(
          422,
          'validation_failed',
          'The GitHub connection request is invalid.',
          { installationId: 'The GitHub installation response is invalid.' },
        )
      }
      const currentNow = now()
      const stored = takeGitHubOAuthState(
        db,
        hashSessionToken(body.state),
        currentNow,
      )
      const redirectUri = githubCallbackUrl(req)
      if (
        !stored ||
        stored.purpose !== 'install' ||
        !safeEqualText(stored.sessionTokenHash, session.tokenHash) ||
        !safeEqualText(stored.redirectUri, redirectUri)
      ) {
        throw new HttpError(
          400,
          'invalid_oauth_state',
          'The GitHub connection request is invalid or expired. Start again from Projects.',
        )
      }
      const pkce = await createGitHubPkcePair()
      const oauthState = createGitHubStateToken()
      insertGitHubOAuthState(db, {
        stateHash: hashSessionToken(oauthState),
        sessionTokenHash: session.tokenHash,
        purpose: 'oauth',
        installationId: body.installationId,
        codeVerifier: pkce.verifier,
        redirectUri,
        createdAt: currentNow,
        expiresAt: currentNow + GITHUB_STATE_TTL_MS,
      })
      try {
        const authorizeUrl = githubProvider.buildAuthorizeUrl({
          state: oauthState,
          codeChallenge: pkce.challenge,
          redirectUri,
        })
        sendJson(res, 200, { authorizeUrl })
      } catch (error) {
        throwGitHubError(error)
      }
      return
    }

    if (pathname === '/api/github/connect/complete') {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      if (!githubProvider) {
        throw new HttpError(
          503,
          'github_not_configured',
          'GitHub integration is not configured on this server.',
        )
      }
      assertJsonContentType(req)
      const body = await readJsonBody(req, 16 * 1024)
      if (
        !isRecord(body) ||
        !hasOnlyKeys(body, ['code', 'state']) ||
        typeof body.code !== 'string' ||
        !body.code ||
        body.code.length > 512 ||
        typeof body.state !== 'string' ||
        !body.state ||
        body.state.length > 256
      ) {
        throw new HttpError(
          422,
          'validation_failed',
          'The GitHub authorization response is invalid.',
          { code: 'The GitHub authorization response is invalid.' },
        )
      }
      const currentNow = now()
      const stored = takeGitHubOAuthState(
        db,
        hashSessionToken(body.state),
        currentNow,
      )
      const redirectUri = githubCallbackUrl(req)
      if (
        !stored ||
        stored.purpose !== 'oauth' ||
        !stored.installationId ||
        !stored.codeVerifier ||
        !safeEqualText(stored.sessionTokenHash, session.tokenHash) ||
        !safeEqualText(stored.redirectUri, redirectUri)
      ) {
        throw new HttpError(
          400,
          'invalid_oauth_state',
          'The GitHub connection request is invalid or expired. Start again from Projects.',
        )
      }
      let installation
      try {
        installation = await githubProvider.verifyInstallation({
          code: body.code,
          codeVerifier: stored.codeVerifier,
          redirectUri: stored.redirectUri,
          installationId: stored.installationId,
        })
      } catch (error) {
        throwGitHubError(error)
      }
      const connection = {
        installationId: installation.installationId,
        accountLogin: installation.accountLogin,
        accountType: installation.accountType,
        connectedAt: new Date(now()).toISOString(),
      }
      saveGitHubConnection(db, connection)
      deleteAllGitHubOAuthStates(db)
      sendJson(res, 200, { connection: publicGitHubConnection(connection) })
      return
    }

    if (pathname === '/api/github/repositories') {
      if (method !== 'GET') {
        methodNotAllowed(res, ['GET'])
        return
      }
      if (!githubProvider) {
        throw new HttpError(
          503,
          'github_not_configured',
          'GitHub integration is not configured on this server.',
        )
      }
      const connection = getGitHubConnection(db)
      if (!connection) {
        throw new HttpError(
          409,
          'github_not_connected',
          'Connect GitHub before loading repositories.',
        )
      }
      let repositories
      try {
        repositories = await githubProvider.listRepositories({
          installationId: connection.installationId,
        })
      } catch (error) {
        throwGitHubError(error)
      }
      const registeredByUrl = new Map(
        listProjects(db).map((project) => [project.repositoryUrl.toLowerCase(), project.id]),
      )
      const enriched = repositories.map((repository) => {
        const projectId = registeredByUrl.get(repository.htmlUrl.toLowerCase())
        return projectId
          ? { ...repository, registered: true, projectId }
          : { ...repository, registered: false }
      })
      sendJson(res, 200, { repositories: enriched })
      return
    }

    if (pathname === '/api/github/projects') {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      if (!githubProvider) {
        throw new HttpError(
          503,
          'github_not_configured',
          'GitHub integration is not configured on this server.',
        )
      }
      const connection = getGitHubConnection(db)
      if (!connection) {
        throw new HttpError(
          409,
          'github_not_connected',
          'Connect GitHub before adding repositories.',
        )
      }
      assertJsonContentType(req)
      const body = await readJsonBody(req, 16 * 1024)
      const rejectSelection = (message) => {
        throw new HttpError(422, 'validation_failed', message, {
          repositoryIds: message,
        })
      }
      if (
        !isRecord(body) ||
        !hasOnlyKeys(body, ['repositoryIds']) ||
        !Array.isArray(body.repositoryIds)
      ) {
        rejectSelection('Choose one or more GitHub repositories.')
      }
      if (body.repositoryIds.length === 0) {
        rejectSelection('Choose at least one GitHub repository.')
      }
      if (body.repositoryIds.length > MAX_GITHUB_REPO_SELECTION) {
        rejectSelection('Choose no more than 50 repositories at a time.')
      }
      const repositoryIds = []
      const seenIds = new Set()
      for (const id of body.repositoryIds) {
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
          rejectSelection('Choose valid GitHub repositories.')
        }
        if (seenIds.has(id)) {
          rejectSelection('Choose each repository only once.')
        }
        seenIds.add(id)
        repositoryIds.push(id)
      }
      let repositories
      try {
        repositories = await githubProvider.listRepositories({
          installationId: connection.installationId,
        })
      } catch (error) {
        throwGitHubError(error)
      }
      const byId = new Map(repositories.map((repository) => [repository.id, repository]))
      const selected = []
      for (const id of repositoryIds) {
        const repository = byId.get(id)
        if (!repository) {
          throw new HttpError(
            422,
            'github_repository_unavailable',
            'One or more selected repositories are not available to the connected GitHub App installation.',
          )
        }
        selected.push(repository)
      }
      const existingProjects = listProjects(db)
      const existingUrls = new Set(
        existingProjects.map((project) => project.repositoryUrl.toLowerCase()),
      )
      for (const repository of selected) {
        const candidate = githubRepositoryToProjectCandidate(repository)
        if (existingUrls.has(candidate.repositoryUrl.toLowerCase())) {
          throw new HttpError(
            409,
            'project_already_registered',
            'One or more selected repositories are already registered.',
          )
        }
      }
      const prepared = []
      const seenProjects = [...existingProjects]
      const timestamp = new Date(now()).toISOString()
      for (const repository of selected) {
        const candidate = githubRepositoryToProjectCandidate(repository)
        const { values, errors } = validateProjectFields(candidate, seenProjects)
        if (hasErrors(errors)) {
          throw new HttpError(
            422,
            'validation_failed',
            'A selected repository has metadata that cannot be registered as a project.',
            errors,
          )
        }
        const project = {
          id: createId('prj'),
          name: values.name,
          repositoryUrl: values.repositoryUrl,
          defaultBranch: values.defaultBranch,
          checksCommand: values.checksCommand,
          createdAt: timestamp,
        }
        prepared.push(project)
        seenProjects.push(project)
      }
      try {
        withTransaction(db, () => {
          for (const project of prepared) insertProjectRows(db, project)
        })
      } catch (error) {
        if (
          error instanceof Error &&
          /UNIQUE constraint failed/i.test(error.message)
        ) {
          throw new HttpError(
            409,
            'project_already_registered',
            'One or more selected repositories are already registered.',
          )
        }
        throw error
      }
      sendJson(res, 201, { projects: prepared })
      return
    }

    if (pathname === '/api/github/disconnect') {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      deleteGitHubConnection(db)
      deleteAllGitHubOAuthStates(db)
      sendJson(res, 200, { ok: true, connected: false })
      return
    }

    if (pathname === '/api/github/model-key') {
      if (method !== 'GET' && method !== 'POST') {
        methodNotAllowed(res, ['GET', 'POST'])
        return
      }
      if (!githubProvider) {
        throw new HttpError(
          503,
          'github_not_configured',
          'GitHub integration is not configured on this server.',
        )
      }
      const connection = getGitHubConnection(db)
      if (!connection) {
        throw new HttpError(
          409,
          'github_not_connected',
          'Connect GitHub before managing the agent model key.',
        )
      }
      if (method === 'GET') {
        const status = await listModelKeyStatuses({
          githubProvider,
          runnerRepository: runnerConfig.repository,
          projects: listProjects(db),
          agentConfig: getAgentConfig(db),
          logger,
        })
        sendJson(res, 200, status)
        return
      }
      assertJsonContentType(req)
      const body = await readJsonBody(req, 64 * 1024)
      const { values, errors } = validateModelKeyBody(body)
      if (hasErrors(errors)) {
        throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
      }
      const saved = await saveModelKey({
        githubProvider,
        runnerRepository: runnerConfig.repository,
        projects: listProjects(db),
        providerId: values.provider,
        apiKey: values.apiKey,
        model: values.model,
        logger,
      })
      let config = getAgentConfig(db)
      if (saved.results.some((result) => result.ok)) {
        config = {
          provider: saved.provider,
          model: saved.model,
          updatedAt: new Date(now()).toISOString(),
        }
        setAgentConfig(db, config)
      }
      sendJson(res, 200, { ...saved, config })
      return
    }

    if (pathname === '/api/github/model-pool' || pathname.startsWith('/api/github/model-pool/')) {
      if (!githubProvider) {
        throw new HttpError(
          503,
          'github_not_configured',
          'GitHub integration is not configured on this server.',
        )
      }
      const connection = getGitHubConnection(db)
      if (!connection) {
        throw new HttpError(
          409,
          'github_not_connected',
          'Connect GitHub before managing the model pool.',
        )
      }
      const projects = listProjects(db)

      if (pathname === '/api/github/model-pool') {
        if (method !== 'GET') {
          methodNotAllowed(res, ['GET'])
          return
        }
        const status = await buildModelPoolStatus({
          githubProvider,
          runnerRepository: runnerConfig.repository,
          projects,
          credentials: listModelCredentials(db),
          models: listAgentModels(db),
          routing: getAgentRouting(db),
          logger,
        })
        sendJson(res, 200, {
          providers: listModelProviders(),
          ...status,
        })
        return
      }

      if (pathname === '/api/github/model-pool/credentials') {
        if (method !== 'POST') {
          methodNotAllowed(res, ['POST'])
          return
        }
        assertJsonContentType(req)
        const body = await readJsonBody(req, 64 * 1024)
        const { values, errors } = validateModelCredentialBody(body)
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        const planned = planCredentialSlot({
          providerId: values.provider,
          requestedSlot: values.slot,
          credentials: listModelCredentials(db),
        })
        if (planned.error) {
          throw new HttpError(409, planned.error.code, planned.error.message)
        }
        const record = buildCredentialRecord({
          existing: planned.existing,
          providerId: values.provider,
          slot: planned.slot,
          label: values.label,
          apiKey: values.apiKey,
          now,
        })
        const results = await saveCredentialSecretToProjects({
          githubProvider,
          runnerRepository: runnerConfig.repository,
          projects,
          providerId: values.provider,
          slot: planned.slot,
          apiKey: values.apiKey,
          logger,
        })
        const stored = results.length === 0 || results.some((result) => result.ok)
        if (stored) {
          if (planned.existing) updateModelCredential(db, record)
          else insertModelCredential(db, record)
        }
        let discoverySummary = { discoveredCount: 0, staleCount: 0, restoredCount: 0 }
        let responseCredential = record
        if (stored) {
          const synced = await syncModelPoolCatalogAfterCredentialSave({
            providerId: values.provider,
            apiKey: values.apiKey,
            credential: record,
            baseUrl: modelBaseUrl,
            fetchImpl: modelFetch,
            now,
            listModels: () => listAgentModels(db),
            insertModel: (model) => insertAgentModel(db, model),
            setModelValidation: (id, result) => setAgentModelValidation(db, id, result),
            setCredentialValidation: (id, result) =>
              setModelCredentialValidation(db, id, result),
          })
          responseCredential = synced.credential
          discoverySummary = synced.summary
        }
        sendJson(res, 200, {
          stored,
          credential: stored ? publicModelCredential(responseCredential) : null,
          ...discoverySummary,
          results,
        })
        return
      }

      if (pathname === '/api/github/model-pool/models') {
        if (method !== 'POST') {
          methodNotAllowed(res, ['POST'])
          return
        }
        assertJsonContentType(req)
        const body = await readJsonBody(req, 64 * 1024)
        const { values, errors } = validateAgentModelBody(body)
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        const built = buildModelRecord({
          input: values,
          credential: getModelCredential(db, values.credentialId),
          existing: getAgentModelByProviderModel(db, values.provider, values.modelId),
          now,
        })
        if (built.error) {
          if (built.error.code === 'model_exists') {
            throw new HttpError(409, 'model_exists', built.error.message)
          }
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', {
            [built.error.field ?? 'credentialId']: built.error.message,
          })
        }
        insertAgentModel(db, built.model)
        sendJson(res, 201, { model: publicAgentModel(built.model) })
        return
      }

      const modelPoolModelMatch = pathname.match(/^\/api\/github\/model-pool\/models\/([^/]+)$/)
      if (modelPoolModelMatch) {
        const modelEntryId = decodeSegment(modelPoolModelMatch[1])
        if (method === 'PATCH') {
          assertJsonContentType(req)
          const body = await readJsonBody(req, 64 * 1024)
          const { values, errors } = validateAgentModelBody(body, { partial: true })
          if (hasErrors(errors)) {
            throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
          }
          const current = getAgentModel(db, modelEntryId)
          if (!current) {
            throw new HttpError(404, 'model_not_found', 'Model entry not found.')
          }
          const updated = applyModelPatch({ model: current, patch: values, now })
          updateAgentModel(db, updated)
          sendJson(res, 200, { model: publicAgentModel(updated) })
          return
        }
        if (method === 'DELETE') {
          if (!deleteAgentModel(db, modelEntryId)) {
            throw new HttpError(404, 'model_not_found', 'Model entry not found.')
          }
          sendJson(res, 200, { ok: true })
          return
        }
        methodNotAllowed(res, ['PATCH', 'DELETE'])
        return
      }

      if (pathname === '/api/github/model-pool/routing') {
        if (method !== 'PUT') {
          methodNotAllowed(res, ['PUT'])
          return
        }
        assertJsonContentType(req)
        const body = await readJsonBody(req, 16 * 1024)
        const { values, errors } = validateAgentRoutingBody(body)
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        const merged = mergeAgentRouting(getAgentRouting(db), values)
        const budgetErrors = validateAgentRoutingBudget(merged)
        if (budgetErrors) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', budgetErrors)
        }
        const saved = setAgentRouting(db, merged, new Date(now()).toISOString())
        sendJson(res, 200, { routing: publicAgentRouting(saved) })
        return
      }

      if (pathname === '/api/github/model-pool/test') {
        if (method !== 'POST') {
          methodNotAllowed(res, ['POST'])
          return
        }
        assertJsonContentType(req)
        const body = await readJsonBody(req, 64 * 1024)
        const { values, errors } = validateModelTestBody(body)
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        const probe = await runModelConnectionCheck({
          providerId: values.provider,
          modelId: values.model,
          apiKey: values.apiKey,
          baseUrl: modelBaseUrl,
          fetchImpl: modelFetch,
          now,
        })
        const status = probe.ok
          ? 'valid'
          : probe.code === 'invalid_key' ||
              probe.code === 'model_unavailable' ||
              probe.code === 'invalid_model'
            ? 'invalid'
            : 'unknown'
        if (values.credentialId) {
          const credential = getModelCredential(db, values.credentialId)
          if (credential && credential.provider === values.provider) {
            setModelCredentialValidation(db, credential.id, {
              status,
              message: probe.message,
              validatedAt: probe.checkedAt,
            })
          }
        }
        if (values.modelEntryId) {
          const model = getAgentModel(db, values.modelEntryId)
          if (model && model.provider === values.provider && model.modelId === values.model) {
            setAgentModelValidation(db, model.id, {
              status,
              message: probe.message,
              validatedAt: probe.checkedAt,
            })
          }
        }
        sendJson(res, 200, probe)
        return
      }

      if (pathname === '/api/github/model-pool/discover') {
        if (method !== 'POST') {
          methodNotAllowed(res, ['POST'])
          return
        }
        assertJsonContentType(req)
        const body = await readJsonBody(req, 64 * 1024)
        const { values, errors } = validateModelDiscoverBody(body)
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        const discovered = await runModelDiscovery({
          providerId: values.provider,
          apiKey: values.apiKey,
          baseUrl: modelBaseUrl,
          fetchImpl: modelFetch,
          now,
        })
        sendJson(res, 200, discovered)
        return
      }

      throw new HttpError(404, 'not_found', 'Not found.')
    }

    if (pathname === '/api/projects') {
      if (method === 'GET') {
        sendJson(res, 200, { projects: listProjects(db) })
        return
      }
      if (method === 'POST') {
        assertJsonContentType(req)
        const body = await readJsonBody(req, 64 * 1024)
        const projects = listProjects(db)
        const { values, errors } = validateProjectCreate(body, projects)
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        const project = {
          id: createId('prj'),
          name: values.name,
          repositoryUrl: values.repositoryUrl,
          defaultBranch: values.defaultBranch,
          checksCommand: values.checksCommand,
          createdAt: new Date(now()).toISOString(),
        }
        insertProjectRows(db, project)
        sendJson(res, 201, { project })
        return
      }
      methodNotAllowed(res, ['GET', 'POST'])
      return
    }

    const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/)
    if (projectMatch) {
      const projectId = decodeSegment(projectMatch[1])
      if (method === 'GET') {
        const project = getProject(db, projectId)
        if (!project) throw projectNotFound()
        sendJson(res, 200, { project })
        return
      }
      if (method === 'PATCH') {
        assertJsonContentType(req)
        const current = getProject(db, projectId)
        if (!current) throw projectNotFound()
        const body = await readJsonBody(req, 64 * 1024)
        const { values, errors } = validateProjectUpdate(body, current, listProjects(db))
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        updateProjectRows(db, { ...current, ...values })
        sendJson(res, 200, { project: getProject(db, projectId) })
        return
      }
      if (method === 'DELETE') {
        const project = getProject(db, projectId)
        if (!project) throw projectNotFound()
        if (projectHasTasks(db, projectId)) {
          throw new HttpError(
            409,
            'project_in_use',
            'This project still has tasks. Delete its finished tasks before removing it.',
          )
        }
        deleteProjectRows(db, projectId)
        sendJson(res, 200, { ok: true })
        return
      }
      methodNotAllowed(res, ['GET', 'PATCH', 'DELETE'])
      return
    }

    if (pathname === '/api/tasks') {
      if (method === 'GET') {
        sendJson(res, 200, { tasks: listTasks(db) })
        return
      }
      if (method === 'POST') {
        enforceRateLimit(taskLimiter, `task-create:${clientIp(req)}`, res)
        assertJsonContentType(req)
        const body = await readJsonBody(req, 64 * 1024)
        const projects = listProjects(db)
        const { values, errors } = validateTaskCreate(body, projects)
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        const project = projects.find((item) => item.id === values.projectId)
        if (!project) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', {
            projectId: 'That project is not registered. Register it first.',
          })
        }
        const timestamp = new Date(now()).toISOString()
        const branchSuffix = createId('run').slice(-6)
        const task = {
          id: createId('tsk'),
          projectId: project.id,
          prompt: values.prompt,
          status: 'queued',
          branchName: makeBranchName(values.prompt, branchSuffix),
          createdAt: timestamp,
          updatedAt: timestamp,
          logs: [
            {
              id: createId('log'),
              at: timestamp,
              level: 'info',
              message: `Task queued for ${project.name}. Waiting for an execution provider to start it.`,
            },
          ],
          tests: [],
          changedFiles: [],
        }
        withTransaction(db, () => insertTaskRows(db, task))
        sendJson(res, 201, { task })
        return
      }
      methodNotAllowed(res, ['GET', 'POST'])
      return
    }

    const taskRunsMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/runs$/)
    if (taskRunsMatch) {
      const taskId = decodeSegment(taskRunsMatch[1])
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      if (!executionStore) {
        throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
      }
      if (!executionCallbackSecret) {
        throw new HttpError(503, 'execution_not_configured', 'Execution callback secret is not configured on this server.')
      }
      if (!executionRunnerSecret) {
        throw new HttpError(503, 'execution_not_configured', 'Execution runner secret is not configured on this server.')
      }
      if (!githubActions) {
        throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
      }
      const task = getTask(db, taskId)
      if (!task) throw taskNotFound()
      let result
      try {
        result = await startTaskRun(executionStore, githubActions, taskId, {
          runnerRepository: runnerConfig.repository,
          runnerRef: runnerConfig.ref,
        })
      } catch (error) {
        throw runnerErrorToHttpError(error)
      }
      sendJson(res, 200, { run: result.run, task: result.task })
      return
    }

    const taskRunMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/run$/)
    if (taskRunMatch) {
      const taskId = decodeSegment(taskRunMatch[1])
      if (method !== 'GET') {
        methodNotAllowed(res, ['GET'])
        return
      }
      if (!executionStore) {
        throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
      }
      let result
      try {
        result = await syncTaskRun(executionStore, githubActions, taskId, {
          runnerRepository: runnerConfig.repository,
          runnerRef: runnerConfig.ref,
        })
      } catch (error) {
        throw runnerErrorToHttpError(error)
      }
      if (!result) throw taskNotFound()
      sendJson(res, 200, { task: result.task, run: result.run })
      return
    }

    const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/)
    if (taskMatch) {
      const taskId = decodeSegment(taskMatch[1])
      if (method === 'GET') {
        const task = getTask(db, taskId)
        if (!task) throw taskNotFound()
        sendJson(res, 200, { task })
        return
      }
      if (method === 'PATCH') {
        assertJsonContentType(req)
        const current = getTask(db, taskId)
        if (!current) throw taskNotFound()
        const body = await readJsonBody(req, 64 * 1024)
        const { errors } = validateTaskUpdate(body)
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        if (!isCancellableStatus(current.status)) {
          throw new HttpError(
            409,
            'invalid_state',
            'Only queued, running, or tasks awaiting approval can be cancelled.',
          )
        }
        const timestamp = new Date(now()).toISOString()
        cancelTaskRows(db, taskId, timestamp, {
          id: createId('log'),
          at: timestamp,
          level: 'warning',
          message: 'Task cancelled from the hub.',
        })
        sendJson(res, 200, { task: getTask(db, taskId) })
        return
      }
      if (method === 'DELETE') {
        const task = getTask(db, taskId)
        if (!task) throw taskNotFound()
        deleteTaskRows(db, taskId)
        sendJson(res, 200, { ok: true })
        return
      }
      methodNotAllowed(res, ['GET', 'PATCH', 'DELETE'])
      return
    }

    if (pathname === '/api/conversations') {
      if (method === 'GET') {
        let projectId = null
        try {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const queryProjectId = url.searchParams.get('projectId')
          if (queryProjectId !== null) projectId = queryProjectId
        } catch {
          // Ignore malformed query strings and list all conversations.
        }
        if (projectId !== null && !getProject(db, projectId)) {
          throw projectNotFound()
        }
        sendJson(res, 200, {
          conversations: listConversations(db, {
            projectId: projectId !== null ? projectId : null,
          }),
        })
        return
      }
      if (method === 'POST') {
        assertJsonContentType(req)
        const body = await readJsonBody(req, 64 * 1024)
        if (!isRecord(body) || !hasOnlyKeys(body, ['projectId', 'title'])) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', {
            projectId: 'Choose a project.',
            title: 'The conversation title is invalid.',
          })
        }
        if (typeof body.projectId !== 'string' || !body.projectId) {
          throw new HttpError(422, 'validation_failed', 'Choose a project.', {
            projectId: 'Choose a project.',
          })
        }
        const project = getProject(db, body.projectId)
        if (!project) {
          throw new HttpError(422, 'validation_failed', 'That project is not registered.', {
            projectId: 'That project is not registered.',
          })
        }
        if (body.title !== undefined && (typeof body.title !== 'string' || body.title.length > 200)) {
          throw new HttpError(422, 'validation_failed', 'The conversation title is invalid.', {
            title: 'The conversation title must be a string of at most 200 characters.',
          })
        }
        const timestamp = new Date(now()).toISOString()
        const conversation = {
          id: createId('conv'),
          projectId: project.id,
          title: body.title ?? '',
          archived: false,
          createdAt: timestamp,
          updatedAt: timestamp,
        }
        insertConversation(db, conversation)
        sendJson(res, 201, { conversation })
        return
      }
      methodNotAllowed(res, ['GET', 'POST'])
      return
    }

    const conversationArchiveMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/archive$/)
    if (conversationArchiveMatch) {
      const conversationId = decodeSegment(conversationArchiveMatch[1])
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      const conversation = getConversation(db, conversationId)
      if (!conversation) {
        throw new HttpError(404, 'conversation_not_found', 'Conversation not found.')
      }
      updateConversationRows(db, conversation.id, { archived: !conversation.archived })
      const updated = getConversation(db, conversation.id)
      sendJson(res, 200, { conversation: updated })
      return
    }

    const conversationMatch = pathname.match(/^\/api\/conversations\/([^/]+)$/)
    if (conversationMatch) {
      const conversationId = decodeSegment(conversationMatch[1])
      if (method === 'GET') {
        const conversation = getConversation(db, conversationId)
        if (!conversation) {
          throw new HttpError(404, 'conversation_not_found', 'Conversation not found.')
        }
        sendJson(res, 200, {
          conversation,
          messages: buildConversationMessages(db, conversation.id),
        })
        return
      }
      if (method === 'PATCH') {
        assertJsonContentType(req)
        const current = getConversation(db, conversationId)
        if (!current) {
          throw new HttpError(404, 'conversation_not_found', 'Conversation not found.')
        }
        const body = await readJsonBody(req, 64 * 1024)
        if (!isRecord(body) || !hasOnlyKeys(body, ['title'])) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', {
            title: 'The conversation title is invalid.',
          })
        }
        if (body.title !== undefined && (typeof body.title !== 'string' || body.title.length > 200)) {
          throw new HttpError(422, 'validation_failed', 'The conversation title is invalid.', {
            title: 'The conversation title must be a string of at most 200 characters.',
          })
        }
        if (body.title !== undefined) {
          updateConversationRows(db, current.id, { title: body.title })
        }
        const updated = getConversation(db, current.id)
        sendJson(res, 200, { conversation: updated })
        return
      }
      if (method === 'DELETE') {
        const current = getConversation(db, conversationId)
        if (!current) {
          throw new HttpError(404, 'conversation_not_found', 'Conversation not found.')
        }
        if (conversationHasActiveTask(db, current.id)) {
          throw new HttpError(
            409,
            'conversation_run_in_progress',
            'This conversation has an active request. Cancel it before removing the conversation.',
          )
        }
        deleteConversationRows(db, current.id)
        sendJson(res, 200, { ok: true })
        return
      }
      methodNotAllowed(res, ['GET', 'PATCH', 'DELETE'])
      return
    }

    const conversationMessagesMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/)
    if (conversationMessagesMatch) {
      const conversationId = decodeSegment(conversationMessagesMatch[1])
      if (method === 'GET') {
        const conversation = getConversation(db, conversationId)
        if (!conversation) {
          throw new HttpError(404, 'conversation_not_found', 'Conversation not found.')
        }
        sendJson(res, 200, { messages: buildConversationMessages(db, conversation.id) })
        return
      }
      if (method === 'POST') {
        assertJsonContentType(req)
        const body = await readJsonBody(req, 64 * 1024)
        if (!isRecord(body) || !hasOnlyKeys(body, ['content', 'runTask'])) {
          throw new HttpError(422, 'validation_failed', 'The message content is required.', {
            content: 'Enter a message.',
          })
        }
        if (
          typeof body.content !== 'string' ||
          body.content.length === 0 ||
          body.content.length > 4000
        ) {
          throw new HttpError(422, 'validation_failed', 'The message content is invalid.', {
            content: 'The message must be between 1 and 4000 characters.',
          })
        }
        const runTask = body.runTask !== false
        if (!runTask) {
          const conversation = getConversation(db, conversationId)
          if (!conversation) throw new HttpError(404, 'conversation_not_found', 'Conversation not found.')
          if (conversation.archived) throw new HttpError(409, 'conversation_archived', 'Unarchive this conversation before adding messages.')
          const timestamp = new Date(now()).toISOString()
          const position = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?').get(conversationId).next_position
          const userMessage = { id: createId('msg'), conversationId, position, role: 'user', content: body.content, taskId: null, executionRunId: null, createdAt: timestamp }
          insertConversationMessage(db, userMessage)
          const agentMessage = { id: createId('msg'), conversationId, position: position + 1, role: 'agent', content: 'I’ve saved this in the conversation. Choose “Run task” when you want me to make code changes.', taskId: null, executionRunId: null, createdAt: new Date(now()).toISOString() }
          insertConversationMessage(db, agentMessage)
          updateConversationRows(db, conversationId, {})
          sendJson(res, 201, { conversation: getConversation(db, conversationId), message: userMessage, agentMessage })
          return
        }
        const previousPr = db.prepare(
          'SELECT t.branch_name, t.pull_request_number, t.pull_request_url, p.repository_url FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.conversation_id = ? AND t.pull_request_url IS NOT NULL ORDER BY t.created_at DESC, t.rowid DESC LIMIT 1',
        ).get(conversationId)
        let reusableBranch = previousPr?.branch_name ?? null
        if (previousPr && githubActions?.getPullRequestState) {
          const repository = new URL(previousPr.repository_url).pathname.split('/').filter(Boolean)
          const pullNumber = previousPr.pull_request_number ?? Number(previousPr.pull_request_url?.match(/\/pull\/(\d+)$/)?.[1])
          const state = await githubActions.getPullRequestState({
            owner: repository[0], repo: repository[1], number: pullNumber,
          })
          if (state !== 'open') reusableBranch = null
        }
        const result = withTransaction(db, () => {
          const conversation = getConversation(db, conversationId)
          if (!conversation) {
            throw new HttpError(404, 'conversation_not_found', 'Conversation not found.')
          }
          if (conversation.archived) {
            throw new HttpError(
              409,
              'conversation_archived',
              'Unarchive this conversation before adding messages.',
            )
          }
          const active = db
            .prepare(
              "SELECT 1 AS found FROM tasks WHERE conversation_id = ? AND status IN ('queued', 'running', 'needs_approval') LIMIT 1",
            )
            .get(conversationId)
          if (active) {
            throw new HttpError(
              409,
              'conversation_run_in_progress',
              'This conversation already has an active request.',
            )
          }
          const previous = db
            .prepare(
              'SELECT * FROM tasks WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
            )
            .get(conversationId)
          const pushedFailedBranch = previous?.status === 'failed' && db.prepare(
            "SELECT 1 AS found FROM task_logs WHERE task_id = ? AND message = ? LIMIT 1",
          ).get(previous.id, `Pushed branch ${previous.branch_name}.`)
          const branchName = previous && (reusableBranch === previous.branch_name || pushedFailedBranch)
            ? previous.branch_name
            : makeBranchName(body.content, createId('run').slice(-6))
          const project = getProject(db, conversation.projectId)
          if (!project) throw projectNotFound()
          const timestamp = new Date(now()).toISOString()
          const task = {
            id: createId('tsk'),
            projectId: conversation.projectId,
            prompt: body.content,
            status: 'queued',
            branchName,
            createdAt: timestamp,
            updatedAt: timestamp,
            logs: [
              {
                id: createId('log'),
                at: timestamp,
                level: 'info',
                message: `Task queued for ${project.name}. Waiting for an execution provider to start it.`,
              },
            ],
            tests: [],
            changedFiles: [],
            conversationId: conversation.id,
          }
          insertTaskRows(db, task)
          const positionRow = db
            .prepare(
              'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?',
            )
            .get(conversationId)
          const message = {
            id: createId('msg'),
            conversationId,
            position: positionRow.next_position,
            role: 'user',
            content: body.content,
            taskId: task.id,
            executionRunId: null,
            createdAt: timestamp,
          }
          insertConversationMessage(db, message)
          return { conversation, message, task }
        })
        sendJson(res, 201, result)
        return
      }
      methodNotAllowed(res, ['GET', 'POST'])
      return
    }

    if (pathname === '/api/groq/improve' || pathname === '/api/groq/transcribe') {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      enforceRateLimit(groqLimiter, `groq:${clientIp(req)}`, res)
      assertJsonContentType(req)
      try {
        if (pathname === '/api/groq/improve') {
          const body = await readJsonBody(req, MAX_IMPROVE_BODY_BYTES)
          sendJson(res, 200, await improveRequest(groq, body))
        } else {
          const body = await readJsonBody(req, MAX_TRANSCRIBE_BODY_BYTES)
          sendJson(res, 200, await transcribeAudio(groq, body))
        }
      } catch (error) {
        throw groqErrorToHttpError(error)
      }
      return
    }

    if (pathname === '/api/migration/import') {
      if (method !== 'POST') {
        methodNotAllowed(res, ['POST'])
        return
      }
      assertJsonContentType(req)
      const body = await readJsonBody(req)
      if (
        !isRecord(body) ||
        !hasOnlyKeys(body, ['version', 'projects', 'tasks']) ||
        body.version !== 1 ||
        !Array.isArray(body.projects) ||
        !Array.isArray(body.tasks)
      ) {
        throw new HttpError(
          400,
          'invalid_migration_payload',
          'Migration data must contain version 1 projects and tasks arrays.',
        )
      }
      if (body.projects.length > 2000 || body.tasks.length > 5000) {
        throw new HttpError(413, 'payload_too_large', 'Migration data is too large.')
      }
      const result = importLegacyData(db, body)
      migrateConversations(db)
      sendJson(res, 200, result)
      return
    }

    throw new HttpError(404, 'not_found', 'API endpoint not found.')
  }

  function handleStatic(req, res, pathname, method) {
    if (method !== 'GET' && method !== 'HEAD') {
      methodNotAllowed(res, ['GET', 'HEAD'])
      return
    }
    if (!staticDir) {
      sendPlain(res, 404, 'Not found')
      return
    }

    let decoded
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      sendPlain(res, 400, 'Bad request')
      return
    }
    if (decoded.includes('\0')) {
      sendPlain(res, 400, 'Bad request')
      return
    }

    const root = resolve(staticDir)
    const relative = decoded.replace(/^\/+/, '')
    let filePath = resolve(root, 'index.html')

    if (relative) {
      if (relative.split('/').some((segment) => segment === '..')) {
        sendPlain(res, 400, 'Bad request')
        return
      }
      const candidate = resolve(root, relative)
      if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
        sendPlain(res, 403, 'Forbidden')
        return
      }
      let stat = null
      try {
        stat = statSync(candidate)
      } catch {
        stat = null
      }
      if (stat && stat.isFile()) {
        filePath = candidate
      } else if (extname(decoded)) {
        sendPlain(res, 404, 'Not found')
        return
      }
    }

    let content
    try {
      content = readFileSync(filePath)
    } catch {
      sendPlain(res, 404, 'Not found')
      return
    }
    const type = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': content.length,
      'Cache-Control': filePath.includes(`${sep}assets${sep}`)
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    })
    if (method === 'HEAD') res.end()
    else res.end(content)
  }

  async function handler(req, res) {
    setBaseHeaders(res)
    const method = req.method ?? 'GET'
    let pathname = '/'
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      pathname = url.pathname

      if (pathname === '/api/health') {
        if (method !== 'GET') {
          methodNotAllowed(res, ['GET'])
          return
        }
        sendJson(res, 200, { status: 'ok' })
        return
      }

      if (pathname === '/api/auth/session') {
        if (method !== 'GET') {
          methodNotAllowed(res, ['GET'])
          return
        }
        const session = getAuth(req)
        if (session) {
          sendJson(res, 200, { authenticated: true, csrfToken: session.csrfToken })
        } else {
          sendJson(res, 200, { authenticated: false })
        }
        return
      }

      if (pathname === '/api/auth/login') {
        if (method !== 'POST') {
          methodNotAllowed(res, ['POST'])
          return
        }
        await handleLogin(req, res)
        return
      }

      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname, method)
        return
      }

      handleStatic(req, res, pathname, method)
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(
          res,
          error.status,
          {
            error: {
              code: error.code,
              message: error.message,
              ...(error.fields ? { fields: error.fields } : {}),
            },
          },
          error.headers,
        )
        return
      }
      try {
        logger.error('[open-agent-hub] request failed', error)
      } catch {
        // Logging must never crash the request handler.
      }
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: {
            code: 'internal_error',
            message: 'The server could not complete the request.',
          },
        })
      } else {
        res.end()
      }
    }
  }

  return {
    handler,
    db,
    close() {
      db.close()
    },
  }
}
