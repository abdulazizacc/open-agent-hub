import {
  GitHubProviderError,
  createGitHubPkcePair,
  createGitHubProviderFromEnv,
  createGitHubStateToken,
  githubRepositoryToProjectCandidate,
} from '../server/github-provider.mjs'
import {
  cancelTask,
  clearRateLimit,
  consumeRateLimit,
  deleteAllGitHubOAuthStates,
  deleteAgentModel,
  deleteConversation,
  deleteExpiredGitHubOAuthStates,
  deleteExpiredSessions,
  deleteGitHubConnection,
  deleteProject,
  deleteSession,
  deleteTask,
  conversationHasActiveTask,
  getAgentConfig,
  getAgentModel,
  getAgentModelByProviderModel,
  getAgentRouting,
  getGitHubConnection,
  getModelCredential,
  getProject,
  getSession,
  getTask,
  insertAgentModel,
  insertGitHubOAuthState,
  insertModelCredential,
  insertProject,
  insertSession,
  insertTask,
  listAgentModels,
  listModelCredentials,
  listProjects,
  listTasks,
  projectHasTasks,
  projectInsertStatement,
  saveGitHubConnection,
  setAgentConfig,
  setAgentModelValidation,
  setAgentRouting,
  setModelCredentialValidation,
  takeGitHubOAuthState,
  updateAgentModel,
  updateModelCredential,
  updateProject,
  createExecutionStore,
  buildTaskInsertStatements,
  listConversations,
  getConversation,
  insertConversation,
  updateConversation,
  listConversationMessages,
  insertConversationMessage,
  getExecutionRun,
  listExecutionRuns,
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
} from '../server/execution-runner.mjs'
import { resolveRunnerConfig } from '../server/repository-policy.mjs'
import {
  SESSION_COOKIE_NAME,
  assertValidWorkerPasswordHash,
  clearSessionCookie,
  createSessionCredentials,
  hashRateLimitKey,
  hashSessionToken,
  parseCookies,
  safeEqualText,
  sessionCookie,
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
} from '../server/validation.mjs'
import { listModelKeyStatuses, saveModelKey } from '../server/model-key.mjs'
import { listModelProviders } from '../server/model-providers.mjs'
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
} from '../server/model-pool.mjs'
import {
  GroqServiceError,
  improveRequest,
  MAX_IMPROVE_BODY_BYTES,
  MAX_TRANSCRIBE_BODY_BYTES,
  resolveGroqConfig,
  transcribeAudio,
} from '../server/groq.mjs'

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_LOGIN_RATE_LIMIT = { windowMs: 15 * 60 * 1000, max: 8 }
const DEFAULT_TASK_RATE_LIMIT = { windowMs: 60 * 1000, max: 30 }
const DEFAULT_GROQ_RATE_LIMIT = { windowMs: 60 * 1000, max: 20 }
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024
const GITHUB_STATE_TTL_MS = 10 * 60 * 1000
const MAX_GITHUB_REPO_SELECTION = 50
const GITHUB_INSTALLATION_ID_PATTERN = /^\d{1,30}$/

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

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
}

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

class ConfigurationError extends Error {}

function jsonResponse(status, payload, extraHeaders = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  for (const [key, value] of Object.entries(extraHeaders)) {
    headers.set(key, value)
  }
  return new Response(JSON.stringify(payload), { status, headers })
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    headers.set(key, value)
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function methodNotAllowed(allowed) {
  return new HttpError(405, 'method_not_allowed', 'Method not allowed.', undefined, {
    Allow: allowed.join(', '),
  })
}

function createId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`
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

function decodeSegment(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new HttpError(400, 'invalid_path', 'The request path is invalid.')
  }
}

function hasFileExtension(pathname) {
  const lastSegment = pathname.split('/').pop() ?? ''
  return lastSegment.includes('.')
}

function parseSessionTtlMs(env) {
  const raw = env.HUB_SESSION_TTL_HOURS
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_SESSION_TTL_MS
  }
  const hours = Number(raw)
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 365) {
    throw new ConfigurationError(
      'HUB_SESSION_TTL_HOURS must be a positive number no greater than 8760.',
    )
  }
  return Math.round(hours * 60 * 60 * 1000)
}

function resolveConfig(env, options) {
  const passwordHash =
    typeof env.HUB_PASSWORD_HASH === 'string' ? env.HUB_PASSWORD_HASH.trim() : ''
  if (!passwordHash) {
    throw new ConfigurationError(
      'HUB_PASSWORD_HASH is not set. Run npm run hash-password and store the result with wrangler secret put HUB_PASSWORD_HASH.',
    )
  }
  try {
    assertValidWorkerPasswordHash(passwordHash)
  } catch (error) {
    throw new ConfigurationError(
      error instanceof Error ? error.message : 'HUB_PASSWORD_HASH is invalid for Cloudflare Workers.',
    )
  }
  if (!env.DB) {
    throw new ConfigurationError('The Cloudflare D1 binding DB is not configured.')
  }
  if (!env.ASSETS) {
    throw new ConfigurationError('The Cloudflare static assets binding ASSETS is not configured.')
  }

  const now = options.now ?? (() => Date.now())
  const githubProvider =
    'githubProvider' in options
      ? options.githubProvider
      : createGitHubProviderFromEnv(env, {
          now,
          fetch: options.githubFetch,
        })
  return {
    db: env.DB,
    assets: env.ASSETS,
    passwordHash,
    now,
    sessionTtlMs: options.sessionTtlMs ?? parseSessionTtlMs(env),
    publicOrigin: (env.HUB_PUBLIC_ORIGIN ?? '').trim().replace(/\/+$/, '') || null,
    maxBodyBytes: options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    loginRateLimit: { ...DEFAULT_LOGIN_RATE_LIMIT, ...(options.loginRateLimit ?? {}) },
    taskRateLimit: { ...DEFAULT_TASK_RATE_LIMIT, ...(options.taskRateLimit ?? {}) },
    groqRateLimit: { ...DEFAULT_GROQ_RATE_LIMIT, ...(options.groqRateLimit ?? {}) },
    logger: options.logger ?? console,
    githubProvider,
    modelFetch: options.modelFetch ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null),
    modelBaseUrl:
      options.modelBaseUrl ??
      (typeof env.HUB_MODEL_API_BASE_URL === 'string' ? env.HUB_MODEL_API_BASE_URL.trim() : ''),
    executionStore: options.executionStore ?? createExecutionStore(env.DB),
    executionCallbackSecret:
      options.executionCallbackSecret ??
      (typeof env.HUB_EXECUTION_CALLBACK_SECRET === 'string' &&
      env.HUB_EXECUTION_CALLBACK_SECRET.trim()
        ? env.HUB_EXECUTION_CALLBACK_SECRET.trim()
        : null),
    executionRunnerSecret:
      options.executionRunnerSecret ?? env.HUB_EXECUTION_RUNNER_SECRET ?? null,
    runnerConfig: resolveRunnerConfig({
      repository: options.runnerRepository ?? env.HUB_RUNNER_REPOSITORY,
      ref: options.runnerRef ?? env.HUB_RUNNER_REF,
    }),
    githubActions: options.githubActions ?? (githubProvider ? createExecutionGithubAdapter(githubProvider, {
      runnerRepository: options.runnerRepository ?? env.HUB_RUNNER_REPOSITORY,
      runnerRef: options.runnerRef ?? env.HUB_RUNNER_REF,
    }) : null),
    groq: resolveGroqConfig(
      {
        apiKey: options.groqApiKey,
        baseUrl: options.groqBaseUrl,
        textModel: options.groqTextModel,
        transcribeModel: options.groqTranscribeModel,
        fetchImpl: options.groqFetch,
        improveTimeoutMs: options.groqImproveTimeoutMs,
        transcribeTimeoutMs: options.groqTranscribeTimeoutMs,
      },
      env,
    ),
  }
}

function expectedOrigin(request, config) {
  if (config.publicOrigin) return config.publicOrigin
  return new URL(request.url).origin
}

function clientAddress(request) {
  const connectingIp = request.headers.get('CF-Connecting-IP')
  return connectingIp?.trim() || 'unknown'
}

function assertAllowedOrigin(request, config) {
  const origin = request.headers.get('Origin')
  if (typeof origin !== 'string' || !origin || origin !== expectedOrigin(request, config)) {
    throw new HttpError(403, 'origin_rejected', 'Request origin is not allowed.')
  }
}

function assertCsrf(request, session) {
  const token = request.headers.get('X-CSRF-Token')
  if (typeof token !== 'string' || !safeEqualText(token, session.csrfToken)) {
    throw new HttpError(
      403,
      'csrf_failed',
      'Security check failed. Refresh the page and try again.',
    )
  }
}

function assertJsonContentType(request) {
  const contentType = request.headers.get('Content-Type')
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

async function readJsonBody(request, limit) {
  const declaredLength = request.headers.get('Content-Length')
  if (declaredLength && Number(declaredLength) > limit) {
    throw new HttpError(413, 'payload_too_large', 'Request body is too large.')
  }
  if (!request.body) {
    throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.')
  }

  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new HttpError(413, 'payload_too_large', 'Request body is too large.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  if (size === 0) {
    throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.')
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  let parsed
  try {
    parsed = JSON.parse(new TextDecoder().decode(body))
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.')
  }
  return parsed
}

async function getAuth(request, db, now) {
  const cookies = parseCookies(request.headers.get('Cookie'))
  const token = cookies[SESSION_COOKIE_NAME]
  if (!token) return null
  const tokenHash = await hashSessionToken(token)
  const session = await getSession(db, tokenHash)
  if (!session) return null
  if (session.expiresAt <= now()) {
    await deleteSession(db, tokenHash)
    return null
  }
  return session
}

async function requireAuth(request, db, now) {
  const session = await getAuth(request, db, now)
  if (!session) {
    throw new HttpError(401, 'authentication_required', 'Sign in to continue.')
  }
  return session
}

async function enforceRateLimit(request, db, scope, limit, now) {
  const key = await hashRateLimitKey(scope, clientAddress(request))
  const result = await consumeRateLimit(db, {
    key,
    windowMs: limit.windowMs,
    max: limit.max,
    now: now(),
  })
  if (!result.allowed) {
    throw new HttpError(
      429,
      'rate_limited',
      `Too many attempts. Try again in ${result.retryAfterSeconds} seconds.`,
      undefined,
      { 'Retry-After': String(result.retryAfterSeconds) },
    )
  }
  return key
}

function cookieIsSecure(request) {
  return new URL(request.url).protocol === 'https:'
}

async function handleLogin(request, config) {
  assertAllowedOrigin(request, config)
  assertJsonContentType(request)

  const rateKey = await enforceRateLimit(
    request,
    config.db,
    'login',
    config.loginRateLimit,
    config.now,
  )
  const body = await readJsonBody(request, 16 * 1024)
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
  if (!(await verifyPassword(body.password, config.passwordHash))) {
    throw new HttpError(401, 'invalid_credentials', 'Incorrect password.')
  }

  await clearRateLimit(config.db, rateKey)
  await deleteExpiredSessions(config.db, config.now())

  const existingSession = await getAuth(request, config.db, config.now)
  if (existingSession) {
    await deleteSession(config.db, existingSession.tokenHash)
  }

  const credentials = await createSessionCredentials()
  const createdAt = config.now()
  await insertSession(config.db, {
    tokenHash: credentials.tokenHash,
    csrfToken: credentials.csrfToken,
    createdAt,
    expiresAt: createdAt + config.sessionTtlMs,
  })

  return jsonResponse(
    200,
    { authenticated: true, csrfToken: credentials.csrfToken },
    {
      'Set-Cookie': sessionCookie(
        credentials.token,
        Math.floor(config.sessionTtlMs / 1000),
        cookieIsSecure(request),
      ),
    },
  )
}

function projectNotFound() {
  return new HttpError(404, 'project_not_found', 'Project not found.')
}

function taskNotFound() {
  return new HttpError(404, 'task_not_found', 'Task not found.')
}

function conversationNotFound() {
  return new HttpError(404, 'conversation_not_found', 'Conversation not found.')
}

async function buildConversationMessages(db, conversationId) {
  const messages = await listConversationMessages(db, conversationId)
  return Promise.all(
    messages.map(async (message) => {
      const task = message.taskId ? await getTask(db, message.taskId) : null
      let run = message.executionRunId
        ? await getExecutionRun(db, message.executionRunId)
        : null
      if (!run && task) {
        const runs = await listExecutionRuns(db, task.id)
        run = runs.length > 0 ? runs[runs.length - 1] : null
      }
      return { ...message, task, run }
    }),
  )
}

function githubCallbackUrl(request, config) {
  return `${expectedOrigin(request, config)}/github/callback`
}

function publicGitHubConnection(connection) {
  return {
    accountLogin: connection.accountLogin,
    accountType: connection.accountType,
    connectedAt: connection.connectedAt,
  }
}

function throwGitHubError(error, config) {
  if (!(error instanceof GitHubProviderError)) throw error
  try {
    config.logger.error('[open-agent-hub] github request failed', error.code)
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

async function handleApi(request, url, method, config) {
  const pathname = url.pathname
  const db = config.db
  const now = config.now

  if (pathname === '/api/auth/logout') {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    const session = await requireAuth(request, db, now)
    assertAllowedOrigin(request, config)
    assertCsrf(request, session)
    await deleteSession(db, session.tokenHash)
    return jsonResponse(
      200,
      { ok: true },
      { 'Set-Cookie': clearSessionCookie(cookieIsSecure(request)) },
    )
  }

  if (pathname === '/api/execution/callback') {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    if (!config.executionStore) {
      throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
    }
    if (!config.executionCallbackSecret) {
      throw new HttpError(503, 'execution_not_configured', 'Execution callback secret is not configured on this server.')
    }
    const providedSecret = request.headers.get('x-execution-callback-secret')
    if (typeof providedSecret !== 'string' || !safeEqualText(providedSecret, config.executionCallbackSecret)) {
      throw new HttpError(401, 'invalid_execution_secret', 'Invalid execution callback secret.')
    }
    const body = await readJsonBody(request, 64 * 1024)
    let result
    try {
      result = await applyExecutionCallback(config.executionStore, body)
    } catch (error) {
      throw runnerErrorToHttpError(error)
    }
    return jsonResponse(200, { task: result.task })
  }

  if (
    pathname === '/api/execution/runner/context' ||
    pathname === '/api/execution/runner/token' ||
    pathname === '/api/execution/runner/next-attempt' ||
    pathname === '/api/execution/runner/catalog-preflight'
  ) {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    if (!config.executionStore || !config.githubActions || !config.executionRunnerSecret) {
      throw new HttpError(503, 'execution_not_configured', 'Execution runner is not configured on this server.')
    }
    const providedSecret = request.headers.get('x-execution-runner-secret')
    if (typeof providedSecret !== 'string' || !safeEqualText(providedSecret, config.executionRunnerSecret)) {
      throw new HttpError(401, 'invalid_execution_runner_secret', 'Invalid execution runner secret.')
    }
    const body = await readJsonBody(request, 64 * 1024)
    try {
      const result =
        pathname === '/api/execution/runner/context'
          ? await getRunnerContext(config.executionStore, body, config.runnerConfig)
          : pathname === '/api/execution/runner/next-attempt'
            ? await claimNextModelAttempt(config.executionStore, body)
            : pathname === '/api/execution/runner/catalog-preflight'
              ? await recordRunnerCatalogPreflight(config.executionStore, body)
              : await getRunnerTargetToken(config.executionStore, config.githubActions, body, config.runnerConfig)
      return jsonResponse(200, result)
    } catch (error) {
      throw runnerErrorToHttpError(error)
    }
  }

  const session = await requireAuth(request, db, now)
  const mutating = method !== 'GET' && method !== 'HEAD'
  if (mutating) {
    assertAllowedOrigin(request, config)
    assertCsrf(request, session)
  }

  if (pathname === '/api/execution/config') {
    if (method !== 'GET') throw methodNotAllowed(['GET'])
    if (!config.executionStore) {
      throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
    }
    const configured = Boolean(config.githubActions && config.executionCallbackSecret && config.executionRunnerSecret)
    return jsonResponse(200, { configured })
  }

  const executionRunMatch = pathname.match(/^\/api\/execution\/runs\/([^/]+)$/)
  if (executionRunMatch) {
    if (method !== 'GET') throw methodNotAllowed(['GET'])
    if (!config.executionStore) {
      throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
    }
    const runId = executionRunMatch[1]
    let run = null
    try {
      run = await config.executionStore.getExecutionRun(runId)
    } catch (error) {
      throw runnerErrorToHttpError(error)
    }
    if (!run) {
      throw new HttpError(404, 'run_not_found', 'Execution run not found.')
    }
    const task = await config.executionStore.getTask(run.taskId)
    if (!task) throw taskNotFound()
    return jsonResponse(200, { task, run })
  }

  const taskRunsMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/runs$/)
  if (taskRunsMatch) {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    if (!config.executionStore) {
      throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
    }
    if (!config.executionCallbackSecret) {
      throw new HttpError(503, 'execution_not_configured', 'Execution callback secret is not configured on this server.')
    }
    if (!config.executionRunnerSecret) {
      throw new HttpError(503, 'execution_not_configured', 'Execution runner secret is not configured on this server.')
    }
    const taskId = taskRunsMatch[1]
    if (!await getTask(config.db, taskId)) throw taskNotFound()
    let result
    try {
      result = await startTaskRun(config.executionStore, config.githubActions, taskId)
    } catch (error) {
      throw runnerErrorToHttpError(error)
    }
    return jsonResponse(200, { run: result.run, task: result.task })
  }

  const taskRunMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/run$/)
  if (taskRunMatch) {
    if (method !== 'GET') throw methodNotAllowed(['GET'])
    if (!config.executionStore) {
      throw new HttpError(503, 'execution_not_configured', 'Execution provider is not configured on this server.')
    }
    let result = null
    try {
      result = await syncTaskRun(config.executionStore, config.githubActions, taskRunMatch[1])
    } catch (error) {
      throw runnerErrorToHttpError(error)
    }
    if (!result) throw taskNotFound()
    return jsonResponse(200, { task: result.task, run: result.run })
  }

  if (pathname === '/api/github/status') {
    if (method !== 'GET') throw methodNotAllowed(['GET'])
    if (!config.githubProvider) {
      return jsonResponse(200, { configured: false, connected: false })
    }
    const connection = await getGitHubConnection(db)
    if (!connection) {
      return jsonResponse(200, { configured: true, connected: false })
    }
    return jsonResponse(200, {
      configured: true,
      connected: true,
      connection: publicGitHubConnection(connection),
    })
  }

  if (pathname === '/api/github/connect/start') {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    if (!config.githubProvider) {
      throw new HttpError(
        503,
        'github_not_configured',
        'GitHub integration is not configured on this server.',
      )
    }
    const currentNow = now()
    const redirectUri = githubCallbackUrl(request, config)
    let activeInstallation = null
    try {
      const installations = await config.githubProvider.listInstallations()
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
      await insertGitHubOAuthState(db, {
        stateHash: await hashSessionToken(oauthState),
        sessionTokenHash: session.tokenHash,
        purpose: 'oauth',
        installationId: activeInstallation.installationId,
        codeVerifier: pkce.verifier,
        redirectUri,
        createdAt: currentNow,
        expiresAt: currentNow + GITHUB_STATE_TTL_MS,
      })
      try {
        const authorizeUrl = config.githubProvider.buildAuthorizeUrl({
          state: oauthState,
          codeChallenge: pkce.challenge,
          redirectUri,
        })
        return jsonResponse(200, { authorizeUrl })
      } catch (error) {
        throwGitHubError(error, config)
      }
    }

    const state = createGitHubStateToken()
    await insertGitHubOAuthState(db, {
      stateHash: await hashSessionToken(state),
      sessionTokenHash: session.tokenHash,
      purpose: 'install',
      installationId: null,
      codeVerifier: null,
      redirectUri,
      createdAt: currentNow,
      expiresAt: currentNow + GITHUB_STATE_TTL_MS,
    })
    try {
      const installUrl = config.githubProvider.buildInstallUrl({ state })
      return jsonResponse(200, { installUrl })
    } catch (error) {
      throwGitHubError(error, config)
    }
  }

  if (pathname === '/api/github/connect/install') {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    if (!config.githubProvider) {
      throw new HttpError(
        503,
        'github_not_configured',
        'GitHub integration is not configured on this server.',
      )
    }
    assertJsonContentType(request)
    const body = await readJsonBody(request, 16 * 1024)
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
    const stored = await takeGitHubOAuthState(
      db,
      await hashSessionToken(body.state),
      currentNow,
    )
    const redirectUri = githubCallbackUrl(request, config)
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
    await insertGitHubOAuthState(db, {
      stateHash: await hashSessionToken(oauthState),
      sessionTokenHash: session.tokenHash,
      purpose: 'oauth',
      installationId: body.installationId,
      codeVerifier: pkce.verifier,
      redirectUri,
      createdAt: currentNow,
      expiresAt: currentNow + GITHUB_STATE_TTL_MS,
    })
    try {
      const authorizeUrl = config.githubProvider.buildAuthorizeUrl({
        state: oauthState,
        codeChallenge: pkce.challenge,
        redirectUri,
      })
      return jsonResponse(200, { authorizeUrl })
    } catch (error) {
      throwGitHubError(error, config)
    }
  }

  if (pathname === '/api/github/connect/complete') {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    if (!config.githubProvider) {
      throw new HttpError(
        503,
        'github_not_configured',
        'GitHub integration is not configured on this server.',
      )
    }
    assertJsonContentType(request)
    const body = await readJsonBody(request, 16 * 1024)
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
    const stored = await takeGitHubOAuthState(
      db,
      await hashSessionToken(body.state),
      currentNow,
    )
    const redirectUri = githubCallbackUrl(request, config)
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
      installation = await config.githubProvider.verifyInstallation({
        code: body.code,
        codeVerifier: stored.codeVerifier,
        redirectUri: stored.redirectUri,
        installationId: stored.installationId,
      })
    } catch (error) {
      throwGitHubError(error, config)
    }
    const connection = {
      installationId: installation.installationId,
      accountLogin: installation.accountLogin,
      accountType: installation.accountType,
      connectedAt: new Date(now()).toISOString(),
    }
    await saveGitHubConnection(db, connection)
    await deleteAllGitHubOAuthStates(db)
    return jsonResponse(200, { connection: publicGitHubConnection(connection) })
  }

  if (pathname === '/api/github/repositories') {
    if (method !== 'GET') throw methodNotAllowed(['GET'])
    if (!config.githubProvider) {
      throw new HttpError(
        503,
        'github_not_configured',
        'GitHub integration is not configured on this server.',
      )
    }
    const connection = await getGitHubConnection(db)
    if (!connection) {
      throw new HttpError(
        409,
        'github_not_connected',
        'Connect GitHub before loading repositories.',
      )
    }
    let repositories
    try {
      repositories = await config.githubProvider.listRepositories({
        installationId: connection.installationId,
      })
    } catch (error) {
      throwGitHubError(error, config)
    }
    const registeredByUrl = new Map(
      (await listProjects(db)).map((project) => [
        project.repositoryUrl.toLowerCase(),
        project.id,
      ]),
    )
    const enriched = repositories.map((repository) => {
      const projectId = registeredByUrl.get(repository.htmlUrl.toLowerCase())
      return projectId
        ? { ...repository, registered: true, projectId }
        : { ...repository, registered: false }
    })
    return jsonResponse(200, { repositories: enriched })
  }

  if (pathname === '/api/github/projects') {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    if (!config.githubProvider) {
      throw new HttpError(
        503,
        'github_not_configured',
        'GitHub integration is not configured on this server.',
      )
    }
    const connection = await getGitHubConnection(db)
    if (!connection) {
      throw new HttpError(
        409,
        'github_not_connected',
        'Connect GitHub before adding repositories.',
      )
    }
    assertJsonContentType(request)
    const body = await readJsonBody(request, 16 * 1024)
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
      repositories = await config.githubProvider.listRepositories({
        installationId: connection.installationId,
      })
    } catch (error) {
      throwGitHubError(error, config)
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
    const existingProjects = await listProjects(db)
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
      await db.batch(prepared.map((project) => projectInsertStatement(db, project)))
    } catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
        throw new HttpError(
          409,
          'project_already_registered',
          'One or more selected repositories are already registered.',
        )
      }
      throw error
    }
    return jsonResponse(201, { projects: prepared })
  }

  if (pathname === '/api/github/disconnect') {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    await deleteGitHubConnection(db)
    await deleteAllGitHubOAuthStates(db)
    return jsonResponse(200, { ok: true, connected: false })
  }

  if (pathname === '/api/github/model-key') {
    if (method !== 'GET' && method !== 'POST') {
      throw methodNotAllowed(['GET', 'POST'])
    }
    if (!config.githubProvider) {
      throw new HttpError(
        503,
        'github_not_configured',
        'GitHub integration is not configured on this server.',
      )
    }
    const connection = await getGitHubConnection(db)
    if (!connection) {
      throw new HttpError(
        409,
        'github_not_connected',
        'Connect GitHub before managing the agent model key.',
      )
    }
    if (method === 'GET') {
      const status = await listModelKeyStatuses({
        githubProvider: config.githubProvider,
        runnerRepository: config.runnerConfig.repository,
        projects: await listProjects(db),
        agentConfig: await getAgentConfig(db),
        logger: config.logger,
      })
      return jsonResponse(200, status)
    }
    assertJsonContentType(request)
    const body = await readJsonBody(request, 64 * 1024)
    const { values, errors } = validateModelKeyBody(body)
    if (hasErrors(errors)) {
      throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
    }
    const saved = await saveModelKey({
      githubProvider: config.githubProvider,
      runnerRepository: config.runnerConfig.repository,
      projects: await listProjects(db),
      providerId: values.provider,
      apiKey: values.apiKey,
      model: values.model,
      logger: config.logger,
    })
    let agentConfig = await getAgentConfig(db)
    if (saved.results.some((result) => result.ok)) {
      agentConfig = {
        provider: saved.provider,
        model: saved.model,
        updatedAt: new Date(now()).toISOString(),
      }
      await setAgentConfig(db, agentConfig)
    }
    return jsonResponse(200, { ...saved, config: agentConfig })
  }

  if (pathname === '/api/github/model-pool' || pathname.startsWith('/api/github/model-pool/')) {
    if (!config.githubProvider) {
      throw new HttpError(
        503,
        'github_not_configured',
        'GitHub integration is not configured on this server.',
      )
    }
    const connection = await getGitHubConnection(db)
    if (!connection) {
      throw new HttpError(
        409,
        'github_not_connected',
        'Connect GitHub before managing the model pool.',
      )
    }
    const projects = await listProjects(db)

    if (pathname === '/api/github/model-pool') {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      const status = await buildModelPoolStatus({
        githubProvider: config.githubProvider,
        runnerRepository: config.runnerConfig.repository,
        projects,
        credentials: await listModelCredentials(db),
        models: await listAgentModels(db),
        routing: await getAgentRouting(db),
        logger: config.logger,
      })
      return jsonResponse(200, {
        providers: listModelProviders(),
        ...status,
      })
    }

    if (pathname === '/api/github/model-pool/credentials') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      assertJsonContentType(request)
      const body = await readJsonBody(request, 64 * 1024)
      const { values, errors } = validateModelCredentialBody(body)
      if (hasErrors(errors)) {
        throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
      }
      const planned = planCredentialSlot({
        providerId: values.provider,
        requestedSlot: values.slot,
        credentials: await listModelCredentials(db),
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
        githubProvider: config.githubProvider,
        runnerRepository: config.runnerConfig.repository,
        projects,
        providerId: values.provider,
        slot: planned.slot,
        apiKey: values.apiKey,
        logger: config.logger,
      })
      const stored = results.length === 0 || results.some((result) => result.ok)
      if (stored) {
        if (planned.existing) await updateModelCredential(db, record)
        else await insertModelCredential(db, record)
      }
      let discoverySummary = { discoveredCount: 0, staleCount: 0, restoredCount: 0 }
      let responseCredential = record
      if (stored) {
        const synced = await syncModelPoolCatalogAfterCredentialSave({
          providerId: values.provider,
          apiKey: values.apiKey,
          credential: record,
          baseUrl: config.modelBaseUrl,
          fetchImpl: config.modelFetch,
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
      return jsonResponse(200, {
        stored,
        credential: stored ? publicModelCredential(responseCredential) : null,
        ...discoverySummary,
        results,
      })
    }

    if (pathname === '/api/github/model-pool/models') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      assertJsonContentType(request)
      const body = await readJsonBody(request, 64 * 1024)
      const { values, errors } = validateAgentModelBody(body)
      if (hasErrors(errors)) {
        throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
      }
      const built = buildModelRecord({
        input: values,
        credential: await getModelCredential(db, values.credentialId),
        existing: await getAgentModelByProviderModel(db, values.provider, values.modelId),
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
      await insertAgentModel(db, built.model)
      return jsonResponse(201, { model: publicAgentModel(built.model) })
    }

    const modelPoolModelMatch = pathname.match(/^\/api\/github\/model-pool\/models\/([^/]+)$/)
    if (modelPoolModelMatch) {
      const modelEntryId = decodeSegment(modelPoolModelMatch[1])
      if (method === 'PATCH') {
        assertJsonContentType(request)
        const body = await readJsonBody(request, 64 * 1024)
        const { values, errors } = validateAgentModelBody(body, { partial: true })
        if (hasErrors(errors)) {
          throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
        }
        const current = await getAgentModel(db, modelEntryId)
        if (!current) {
          throw new HttpError(404, 'model_not_found', 'Model entry not found.')
        }
        const updated = applyModelPatch({ model: current, patch: values, now })
        await updateAgentModel(db, updated)
        return jsonResponse(200, { model: publicAgentModel(updated) })
      }
      if (method === 'DELETE') {
        const deleted = await deleteAgentModel(db, modelEntryId)
        if (!deleted) {
          throw new HttpError(404, 'model_not_found', 'Model entry not found.')
        }
        return jsonResponse(200, { ok: true })
      }
      throw methodNotAllowed(['PATCH', 'DELETE'])
    }

    if (pathname === '/api/github/model-pool/routing') {
      if (method !== 'PUT') throw methodNotAllowed(['PUT'])
      assertJsonContentType(request)
      const body = await readJsonBody(request, 16 * 1024)
      const { values, errors } = validateAgentRoutingBody(body)
      if (hasErrors(errors)) {
        throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
      }
      const merged = mergeAgentRouting(await getAgentRouting(db), values)
      const budgetErrors = validateAgentRoutingBudget(merged)
      if (budgetErrors) {
        throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', budgetErrors)
      }
      const saved = await setAgentRouting(db, merged, new Date(now()).toISOString())
      return jsonResponse(200, { routing: publicAgentRouting(saved) })
    }

    if (pathname === '/api/github/model-pool/test') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      assertJsonContentType(request)
      const body = await readJsonBody(request, 64 * 1024)
      const { values, errors } = validateModelTestBody(body)
      if (hasErrors(errors)) {
        throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
      }
      const probe = await runModelConnectionCheck({
        providerId: values.provider,
        modelId: values.model,
        apiKey: values.apiKey,
        baseUrl: config.modelBaseUrl,
        fetchImpl: config.modelFetch,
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
        const credential = await getModelCredential(db, values.credentialId)
        if (credential && credential.provider === values.provider) {
          await setModelCredentialValidation(db, credential.id, {
            status,
            message: probe.message,
            validatedAt: probe.checkedAt,
          })
        }
      }
      if (values.modelEntryId) {
        const model = await getAgentModel(db, values.modelEntryId)
        if (model && model.provider === values.provider && model.modelId === values.model) {
          await setAgentModelValidation(db, model.id, {
            status,
            message: probe.message,
            validatedAt: probe.checkedAt,
          })
        }
      }
      return jsonResponse(200, probe)
    }

    if (pathname === '/api/github/model-pool/discover') {
      if (method !== 'POST') {
        return methodNotAllowed(['POST'])
      }
      assertJsonContentType(request)
      const body = await readJsonBody(request, 64 * 1024)
      const { values, errors } = validateModelDiscoverBody(body)
      if (hasErrors(errors)) {
        throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
      }
      const discovered = await runModelDiscovery({
        providerId: values.provider,
        apiKey: values.apiKey,
        baseUrl: config.modelBaseUrl,
        fetchImpl: config.modelFetch,
        now,
      })
      return jsonResponse(200, discovered)
    }

    throw new HttpError(404, 'not_found', 'Not found.')
  }

  if (pathname === '/api/projects') {
    if (method === 'GET') {
      return jsonResponse(200, { projects: await listProjects(db) })
    }
    if (method === 'POST') {
      assertJsonContentType(request)
      const body = await readJsonBody(request, 64 * 1024)
      const projects = await listProjects(db)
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
      await insertProject(db, project)
      return jsonResponse(201, { project })
    }
    throw methodNotAllowed(['GET', 'POST'])
  }

  const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/)
  if (projectMatch) {
    const projectId = decodeSegment(projectMatch[1])
    if (method === 'GET') {
      const project = await getProject(db, projectId)
      if (!project) throw projectNotFound()
      return jsonResponse(200, { project })
    }
    if (method === 'PATCH') {
      assertJsonContentType(request)
      const current = await getProject(db, projectId)
      if (!current) throw projectNotFound()
      const body = await readJsonBody(request, 64 * 1024)
      const { values, errors } = validateProjectUpdate(body, current, await listProjects(db))
      if (hasErrors(errors)) {
        throw new HttpError(422, 'validation_failed', 'Check the highlighted fields.', errors)
      }
      await updateProject(db, { ...current, ...values })
      const updated = await getProject(db, projectId)
      if (!updated) throw projectNotFound()
      return jsonResponse(200, { project: updated })
    }
    if (method === 'DELETE') {
      const project = await getProject(db, projectId)
      if (!project) throw projectNotFound()
      if (await projectHasTasks(db, projectId)) {
        throw new HttpError(
          409,
          'project_in_use',
          'This project still has tasks. Delete its finished tasks before removing it.',
        )
      }
      await deleteProject(db, projectId)
      return jsonResponse(200, { ok: true })
    }
    throw methodNotAllowed(['GET', 'PATCH', 'DELETE'])
  }

  if (pathname === '/api/tasks') {
    if (method === 'GET') {
      return jsonResponse(200, { tasks: await listTasks(db) })
    }
    if (method === 'POST') {
      await enforceRateLimit(
        request,
        db,
        'task-create',
        config.taskRateLimit,
        now,
      )
      assertJsonContentType(request)
      const body = await readJsonBody(request, 64 * 1024)
      const projects = await listProjects(db)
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
      await insertTask(db, task)
      return jsonResponse(201, { task })
    }
    throw methodNotAllowed(['GET', 'POST'])
  }

  const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/)
  if (taskMatch) {
    const taskId = decodeSegment(taskMatch[1])
    if (method === 'GET') {
      const task = await getTask(db, taskId)
      if (!task) throw taskNotFound()
      return jsonResponse(200, { task })
    }
    if (method === 'PATCH') {
      assertJsonContentType(request)
      const current = await getTask(db, taskId)
      if (!current) throw taskNotFound()
      const body = await readJsonBody(request, 64 * 1024)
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
      await cancelTask(db, taskId, timestamp, {
        id: createId('log'),
        at: timestamp,
        level: 'warning',
        message: 'Task cancelled from the hub.',
      })
      const updated = await getTask(db, taskId)
      if (!updated) throw taskNotFound()
      return jsonResponse(200, { task: updated })
    }
    if (method === 'DELETE') {
      const task = await getTask(db, taskId)
      if (!task) throw taskNotFound()
      await deleteTask(db, taskId)
      return jsonResponse(200, { ok: true })
    }
    throw methodNotAllowed(['GET', 'PATCH', 'DELETE'])
  }


  if (pathname === '/api/conversations') {
    if (method === 'GET') {
      let projectId = null
      try {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const queryProjectId = url.searchParams.get('projectId')
        if (queryProjectId !== null) projectId = queryProjectId
      } catch {
        // Ignore malformed query strings and list all conversations.
      }
      if (projectId !== null && !(await getProject(db, projectId))) throw projectNotFound()
      return jsonResponse(200, {
        conversations: await listConversations(db, {
          projectId: projectId !== null ? projectId : null,
        }),
      })
    }
    if (method === 'POST') {
      assertJsonContentType(request)
      const body = await readJsonBody(request, 64 * 1024)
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
      const project = await getProject(db, body.projectId)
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
      await insertConversation(db, conversation)
      return jsonResponse(201, { conversation })
    }
    throw methodNotAllowed(['GET', 'POST'])
  }

  const conversationArchiveMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/archive$/)
  if (conversationArchiveMatch) {
    const conversationId = decodeSegment(conversationArchiveMatch[1])
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    const conversation = await getConversation(db, conversationId)
    if (!conversation) throw conversationNotFound()
    await updateConversation(db, conversation.id, { archived: !conversation.archived })
    const updated = await getConversation(db, conversation.id)
    return jsonResponse(200, { conversation: updated })
  }

  const conversationMatch = pathname.match(/^\/api\/conversations\/([^/]+)$/)
  if (conversationMatch) {
    const conversationId = decodeSegment(conversationMatch[1])
    if (method === 'GET') {
      const conversation = await getConversation(db, conversationId)
      if (!conversation) throw conversationNotFound()
      return jsonResponse(200, {
        conversation,
        messages: await buildConversationMessages(db, conversation.id),
      })
    }
    if (method === 'PATCH') {
      assertJsonContentType(request)
      const current = await getConversation(db, conversationId)
      if (!current) throw conversationNotFound()
      const body = await readJsonBody(request, 64 * 1024)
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
        await updateConversation(db, current.id, { title: body.title })
      }
      const updated = await getConversation(db, current.id)
      return jsonResponse(200, { conversation: updated })
    }
    if (method === 'DELETE') {
      const current = await getConversation(db, conversationId)
      if (!current) throw conversationNotFound()
      if (await conversationHasActiveTask(db, current.id)) {
        throw new HttpError(
          409,
          'conversation_run_in_progress',
          'This conversation has an active request. Cancel it before removing the conversation.',
        )
      }
      await deleteConversation(db, current.id)
      return jsonResponse(200, { ok: true })
    }
    throw methodNotAllowed(['GET', 'PATCH', 'DELETE'])
  }

  const conversationMessagesMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/)
  if (conversationMessagesMatch) {
    const conversationId = decodeSegment(conversationMessagesMatch[1])
    if (method === 'GET') {
      const conversation = await getConversation(db, conversationId)
      if (!conversation) throw conversationNotFound()
      return jsonResponse(200, {
        messages: await buildConversationMessages(db, conversation.id),
      })
    }
    if (method === 'POST') {
      assertJsonContentType(request)
      const body = await readJsonBody(request, 64 * 1024)
      if (!isRecord(body) || !hasOnlyKeys(body, ['content', 'runTask'])) {
        throw new HttpError(422, 'validation_failed', 'The message content is required.', {
          content: 'Enter a message.',
        })
      }
      if (typeof body.content !== 'string' || body.content.length === 0 || body.content.length > 4000) {
        throw new HttpError(422, 'validation_failed', 'The message content is invalid.', {
          content: 'The message must be between 1 and 4000 characters.',
        })
      }
      if (body.runTask === false) {
        const conversation = await getConversation(db, conversationId)
        if (!conversation) throw conversationNotFound()
        if (conversation.archived) throw new HttpError(409, 'conversation_archived', 'Unarchive this conversation before adding messages.')
        const timestamp = new Date(now()).toISOString()
        const row = await db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?').bind(conversationId).first()
        const message = { id: createId('msg'), conversationId, position: row.next_position, role: 'user', content: body.content, taskId: null, executionRunId: null, createdAt: timestamp }
        await insertConversationMessage(db, message)
        const agentMessage = { id: createId('msg'), conversationId, position: row.next_position + 1, role: 'agent', content: 'I’ve saved this in the conversation. Choose “Run task” when you want me to make code changes.', taskId: null, executionRunId: null, createdAt: new Date(now()).toISOString() }
        await insertConversationMessage(db, agentMessage)
        return jsonResponse(201, { conversation: await getConversation(db, conversationId), message, agentMessage })
      }
      const conversation = await getConversation(db, conversationId)
      if (!conversation) throw conversationNotFound()
      if (conversation.archived) {
        throw new HttpError(409, 'conversation_archived', 'Unarchive this conversation before adding messages.')
      }
      const active = await db
        .prepare(
          "SELECT 1 AS found FROM tasks WHERE conversation_id = ? AND status IN ('queued', 'running', 'needs_approval') LIMIT 1",
        )
        .bind(conversationId)
        .first()
      if (active) {
        throw new HttpError(409, 'conversation_run_in_progress', 'This conversation already has an active request.')
      }
      const previous = await db
        .prepare(
          'SELECT * FROM tasks WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
        )
        .bind(conversationId)
        .first()
      const project = await getProject(db, conversation.projectId)
      if (!project) throw projectNotFound()
      const previousPr = await db.prepare(
        'SELECT branch_name, pull_request_number, pull_request_url FROM tasks WHERE conversation_id = ? AND pull_request_url IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1',
      ).bind(conversationId).first()
      let reusableBranch = previousPr?.branch_name ?? null
      if (previousPr) {
        if (config.githubActions?.getPullRequestState) {
          const repository = new URL(project.repositoryUrl).pathname.split('/').filter(Boolean)
          const pullNumber = previousPr.pull_request_number ?? Number(previousPr.pull_request_url.match(/\/pull\/(\d+)$/)?.[1])
          const state = await config.githubActions.getPullRequestState({
            owner: repository[0], repo: repository[1], number: pullNumber,
          })
          if (state !== 'open') reusableBranch = null
        }
      }
      const pushedFailedBranch = previous?.status === 'failed' && await db.prepare(
        'SELECT 1 AS found FROM task_logs WHERE task_id = ? AND message = ? LIMIT 1',
      ).bind(previous.id, `Pushed branch ${previous.branch_name}.`).first()
      const branchName = previous && (reusableBranch === previous.branch_name || pushedFailedBranch)
        ? previous.branch_name
        : makeBranchName(body.content, createId('run').slice(-6))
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
      const positionRow = await db
        .prepare(
          'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?',
        )
        .bind(conversationId)
        .first()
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
      try {
        await db.batch([
          ...buildTaskInsertStatements(db, task),
          db.prepare(
            `INSERT INTO conversation_messages
             (id, conversation_id, position, role, content, task_id, execution_run_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(message.id, message.conversationId, message.position, message.role,
            message.content, message.taskId, null, message.createdAt),
        ])
      } catch (error) {
        if (String(error).includes('UNIQUE constraint failed')) {
          throw new HttpError(409, 'conversation_run_in_progress', 'This conversation already has an active request.')
        }
        throw error
      }
      return jsonResponse(201, { conversation, message, task })
    }
    throw methodNotAllowed(['GET', 'POST'])
  }
  if (pathname === '/api/groq/improve' || pathname === '/api/groq/transcribe') {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    await enforceRateLimit(request, db, 'groq', config.groqRateLimit, now)
    assertJsonContentType(request)
    try {
      if (pathname === '/api/groq/improve') {
        const body = await readJsonBody(request, MAX_IMPROVE_BODY_BYTES)
        return jsonResponse(200, await improveRequest(config.groq, body))
      }
      const body = await readJsonBody(request, MAX_TRANSCRIBE_BODY_BYTES)
      return jsonResponse(200, await transcribeAudio(config.groq, body))
    } catch (error) {
      throw groqErrorToHttpError(error)
    }
  }

  if (pathname === '/api/migration/import') {
    if (method !== 'POST') throw methodNotAllowed(['POST'])
    assertJsonContentType(request)
    const body = await readJsonBody(request, config.maxBodyBytes)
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
    const result = await importLegacyData(db, body)
    return jsonResponse(200, result)
  }

  throw new HttpError(404, 'not_found', 'API endpoint not found.')
}

async function handleStatic(request, url, method, config) {
  if (method !== 'GET' && method !== 'HEAD') throw methodNotAllowed(['GET', 'HEAD'])
  const assetResponse = await config.assets.fetch(request)
  if (assetResponse.status !== 404) return assetResponse

  // Keep API-like missing assets as 404s while serving the SPA shell for
  // client-side routes that have no file extension.
  if (url.pathname.startsWith('/assets/') || hasFileExtension(url.pathname)) {
    return assetResponse
  }
  const indexUrl = new URL('/index.html', url)
  const indexRequest = new Request(indexUrl.toString(), {
    method: request.method,
    headers: request.headers,
  })
  return config.assets.fetch(indexRequest)
}

export function createWorkerApp(env, options = {}) {
  const config = resolveConfig(env, options)

  async function fetch(request) {
    try {
      const url = new URL(request.url)
      const method = request.method.toUpperCase()

      if (url.pathname === '/api/health') {
        if (method !== 'GET') throw methodNotAllowed(['GET'])
        try {
          await config.db.prepare('SELECT 1 AS ok').first()
        } catch (error) {
          try {
            config.logger.error('[open-agent-hub] health check failed', error)
          } catch {
            // Logging must never crash the request handler.
          }
          throw new HttpError(503, 'database_unavailable', 'The database is unavailable.')
        }
        const response = jsonResponse(200, { status: 'ok' })
        return withSecurityHeaders(response)
      }

      if (url.pathname === '/api/auth/session') {
        if (method !== 'GET') throw methodNotAllowed(['GET'])
        const session = await getAuth(request, config.db, config.now)
        const response = session
          ? jsonResponse(200, { authenticated: true, csrfToken: session.csrfToken })
          : jsonResponse(200, { authenticated: false })
        return withSecurityHeaders(response)
      }

      if (url.pathname === '/api/auth/login') {
        if (method !== 'POST') throw methodNotAllowed(['POST'])
        return withSecurityHeaders(await handleLogin(request, config))
      }

      if (url.pathname.startsWith('/api/')) {
        return withSecurityHeaders(await handleApi(request, url, method, config))
      }

      return withSecurityHeaders(await handleStatic(request, url, method, config))
    } catch (error) {
      if (error instanceof HttpError) {
        return withSecurityHeaders(
          jsonResponse(
            error.status,
            {
              error: {
                code: error.code,
                message: error.message,
                ...(error.fields ? { fields: error.fields } : {}),
              },
            },
            error.headers,
          ),
        )
      }
      try {
        config.logger.error('[open-agent-hub] request failed', error)
      } catch {
        // Logging must never crash the request handler.
      }
      return withSecurityHeaders(
        jsonResponse(500, {
          error: {
            code: 'internal_error',
            message: 'The server could not complete the request.',
          },
        }),
      )
    }
  }

  return { fetch }
}

export async function handleRequest(request, env, options = {}) {
  let app
  try {
    app = createWorkerApp(env, options)
  } catch (error) {
    try {
      console.error(
        '[open-agent-hub] configuration error:',
        error instanceof Error ? error.message : 'unknown configuration error',
      )
    } catch {
      // Ignore logging failures.
    }
    return withSecurityHeaders(
      jsonResponse(503, {
        error: {
          code: 'service_unavailable',
          message: 'The hub server is not configured correctly.',
        },
      }),
    )
  }
  return app.fetch(request)
}
