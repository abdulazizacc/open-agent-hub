import { SESSION_COOKIE_NAME } from './cookies.mjs'
import { HttpError } from './errors.mjs'

export async function getAuthSession(deps, req) {
  const cookies = deps.crypto.parseCookies(req.header('cookie'))
  const token = cookies[SESSION_COOKIE_NAME]
  if (!token) return null
  const tokenHash = await deps.crypto.hashToken(token)
  const session = await deps.store.getSession(tokenHash)
  if (!session) return null
  if (session.expiresAt <= deps.now()) {
    await deps.store.deleteSession(tokenHash)
    return null
  }
  return session
}

export async function requireAuth(deps, req) {
  const session = await getAuthSession(deps, req)
  if (!session) {
    throw new HttpError(401, 'authentication_required', 'Sign in to continue.')
  }
  return session
}
