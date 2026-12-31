import { readFileSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { createExecutionGithubAdapter } from './execution-runner.mjs'
import { createApiHandler, errorToResponse } from './http/api.mjs'
import { HttpError } from './http/errors.mjs'
import { resolveRunnerConfig } from './repository-policy.mjs'
import {
  assertValidPasswordHash,
  createRateLimiter,
  createSessionCredentials,
  hashSessionToken,
  parseCookies,
  safeEqualText,
  verifyPassword,
} from './security.mjs'
import { createExecutionStore, openDatabase } from './db.mjs'
import { createServerStore } from './store-adapter.mjs'
import { resolveGroqConfig } from './groq.mjs'

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_LOGIN_RATE_LIMIT = { windowMs: 15 * 60 * 1000, max: 8 }
const DEFAULT_TASK_RATE_LIMIT = { windowMs: 60 * 1000, max: 30 }
const DEFAULT_GROQ_RATE_LIMIT = { windowMs: 60 * 1000, max: 20 }
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024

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
      : null) ?? envRunnerSecret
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

  const limiters = {
    login: createRateLimiter({
      ...DEFAULT_LOGIN_RATE_LIMIT,
      ...(options.loginRateLimit ?? {}),
      now,
    }),
    'task-create': createRateLimiter({
      ...DEFAULT_TASK_RATE_LIMIT,
      ...(options.taskRateLimit ?? {}),
      now,
    }),
    groq: createRateLimiter({
      ...DEFAULT_GROQ_RATE_LIMIT,
      ...(options.groqRateLimit ?? {}),
      now,
    }),
  }

  const store = createServerStore(db)
  const deps = {
    store,
    passwordHash,
    now,
    sessionTtlMs,
    maxBodyBytes,
    logger,
    githubProvider,
    executionStore,
    githubActions,
    runnerConfig,
    executionCallbackSecret,
    executionRunnerSecret,
    modelFetch,
    modelBaseUrl,
    groq,
    crypto: {
      hashToken: hashSessionToken,
      createSessionCredentials,
      verifyPassword,
      safeEqualText,
      parseCookies,
    },
    rateLimit: {
      consume(scope, req) {
        const limiter = limiters[scope]
        const result = limiter.check(`${scope}:${req.clientIp}`)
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
      reset(scope, req) {
        limiters[scope].reset(`${scope}:${req.clientIp}`)
      },
    },
  }
  const handleApi = createApiHandler(deps)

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

  function createNodeRequest(req, method, pathname, searchParams) {
    return {
      method,
      pathname,
      searchParams,
      header(name) {
        const value = req.headers[name]
        return Array.isArray(value) ? value.join(', ') : (value ?? null)
      },
      expectedOrigin: expectedOrigin(req),
      clientIp: clientIp(req),
      cookieSecure,
      maxBodyBytes,
      async readJson(limit = maxBodyBytes) {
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
        try {
          return JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.')
        }
      },
    }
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
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname
      if (!pathname.startsWith('/api/')) {
        handleStatic(req, res, pathname, method)
        return
      }
      try {
        const result = await handleApi(
          createNodeRequest(req, method, pathname, url.searchParams),
        )
        sendJson(res, result.status, result.body, result.headers)
      } catch (error) {
        const result = errorToResponse(error, logger)
        sendJson(res, result.status, result.body, result.headers)
      }
    } catch (error) {
      const result = errorToResponse(error, logger)
      if (!res.headersSent) {
        sendJson(res, result.status, result.body, result.headers)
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
