import { createGitHubProviderFromEnv } from '../server/github-provider.mjs'
import { createExecutionGithubAdapter } from '../server/execution-runner.mjs'
import { resolveRunnerConfig } from '../server/repository-policy.mjs'
import { resolveGroqConfig } from '../server/groq.mjs'
import { createApiHandler, errorToResponse } from '../server/http/api.mjs'
import { HttpError, methodNotAllowed } from '../server/http/errors.mjs'
import {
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
import { clearRateLimit, consumeRateLimit, createExecutionStore } from './db.mjs'
import { createWorkerStore } from './store-adapter.mjs'

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_LOGIN_RATE_LIMIT = { windowMs: 15 * 60 * 1000, max: 8 }
const DEFAULT_TASK_RATE_LIMIT = { windowMs: 60 * 1000, max: 30 }
const DEFAULT_GROQ_RATE_LIMIT = { windowMs: 60 * 1000, max: 20 }
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024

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

function createDeps(config) {
  const { db } = config
  const limits = {
    login: config.loginRateLimit,
    'task-create': config.taskRateLimit,
    groq: config.groqRateLimit,
  }
  return {
    store: createWorkerStore(db),
    passwordHash: config.passwordHash,
    now: config.now,
    sessionTtlMs: config.sessionTtlMs,
    maxBodyBytes: config.maxBodyBytes,
    logger: config.logger,
    githubProvider: config.githubProvider,
    executionStore: config.executionStore,
    githubActions: config.githubActions,
    runnerConfig: config.runnerConfig,
    executionCallbackSecret: config.executionCallbackSecret,
    executionRunnerSecret: config.executionRunnerSecret,
    modelFetch: config.modelFetch,
    modelBaseUrl: config.modelBaseUrl,
    groq: config.groq,
    crypto: {
      hashToken: hashSessionToken,
      createSessionCredentials,
      verifyPassword,
      safeEqualText,
      parseCookies,
    },
    rateLimit: {
      async consume(scope, req) {
        const limit = limits[scope]
        const key = await hashRateLimitKey(scope, req.clientIp)
        const result = await consumeRateLimit(db, {
          key,
          windowMs: limit.windowMs,
          max: limit.max,
          now: config.now(),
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
      },
      async reset(scope, req) {
        const key = await hashRateLimitKey(scope, req.clientIp)
        await clearRateLimit(db, key)
      },
    },
  }
}

function createWorkerRequest(request, url, method, config) {
  return {
    method,
    pathname: url.pathname,
    searchParams: url.searchParams,
    header(name) {
      return request.headers.get(name)
    },
    expectedOrigin: config.publicOrigin ?? url.origin,
    clientIp: request.headers.get('CF-Connecting-IP')?.trim() || 'unknown',
    cookieSecure: url.protocol === 'https:',
    maxBodyBytes: config.maxBodyBytes,
    async readJson(limit = config.maxBodyBytes) {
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
      try {
        return JSON.parse(new TextDecoder().decode(body))
      } catch {
        throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.')
      }
    },
  }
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
  const handleApi = createApiHandler(createDeps(config))

  function toResponse({ status, body, headers }) {
    return jsonResponse(status, body, headers)
  }

  async function fetch(request) {
    try {
      const url = new URL(request.url)
      const method = request.method.toUpperCase()

      if (url.pathname.startsWith('/api/')) {
        const workerRequest = createWorkerRequest(request, url, method, config)
        try {
          return withSecurityHeaders(toResponse(await handleApi(workerRequest)))
        } catch (error) {
          return withSecurityHeaders(toResponse(errorToResponse(error, config.logger)))
        }
      }

      return withSecurityHeaders(await handleStatic(request, url, method, config))
    } catch (error) {
      return withSecurityHeaders(toResponse(errorToResponse(error, config.logger)))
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
