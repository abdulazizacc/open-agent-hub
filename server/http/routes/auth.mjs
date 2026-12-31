import { HttpError } from '../errors.mjs'
import { buildClearSessionCookie, buildSessionCookie } from '../cookies.mjs'
import { getAuthSession, requireAuth } from '../session.mjs'
import { hasOnlyKeys, isRecord } from '../../validation.mjs'

async function health(ctx) {
  try {
    await ctx.store.ping()
  } catch (error) {
    try {
      ctx.deps.logger.error('[open-agent-hub] health check failed', error)
    } catch {
      // Logging must never crash the request handler.
    }
    throw new HttpError(503, 'database_unavailable', 'The database is unavailable.')
  }
  return ctx.json(200, { status: 'ok' })
}

async function session(ctx) {
  const current = await getAuthSession(ctx.deps, ctx.req)
  return current
    ? ctx.json(200, { authenticated: true, csrfToken: current.csrfToken })
    : ctx.json(200, { authenticated: false })
}

async function login(ctx) {
  const { deps, store } = ctx
  ctx.assertAllowedOrigin()
  ctx.assertJsonContentType()
  await deps.rateLimit.consume('login', ctx.req)

  const body = await ctx.req.readJson(16 * 1024)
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
  if (!(await deps.crypto.verifyPassword(body.password, deps.passwordHash))) {
    throw new HttpError(401, 'invalid_credentials', 'Incorrect password.')
  }

  await deps.rateLimit.reset('login', ctx.req)
  await store.deleteExpiredSessions(deps.now())

  const existingSession = await getAuthSession(deps, ctx.req)
  if (existingSession) await store.deleteSession(existingSession.tokenHash)

  const credentials = await deps.crypto.createSessionCredentials()
  const createdAt = deps.now()
  await store.insertSession({
    tokenHash: credentials.tokenHash,
    csrfToken: credentials.csrfToken,
    createdAt,
    expiresAt: createdAt + deps.sessionTtlMs,
  })

  return ctx.json(
    200,
    { authenticated: true, csrfToken: credentials.csrfToken },
    {
      'Set-Cookie': buildSessionCookie(
        credentials.token,
        Math.floor(deps.sessionTtlMs / 1000),
        ctx.req.cookieSecure,
      ),
    },
  )
}

async function logout(ctx) {
  const session = await requireAuth(ctx.deps, ctx.req)
  ctx.assertAllowedOrigin()
  ctx.assertCsrf(session)
  await ctx.store.deleteSession(session.tokenHash)
  return ctx.json(
    200,
    { ok: true },
    { 'Set-Cookie': buildClearSessionCookie(ctx.req.cookieSecure) },
  )
}

export const authRoutes = [
  { method: 'GET', path: '/api/health', handler: health, public: true },
  { method: 'GET', path: '/api/auth/session', handler: session, public: true },
  { method: 'POST', path: '/api/auth/login', handler: login, public: true },
  { method: 'POST', path: '/api/auth/logout', handler: logout, public: true },
]
