import {
  assertValidPbkdf2Hash,
  verifyPasswordPbkdf2,
} from '../server/password-hash.mjs'

export const SESSION_COOKIE_NAME = 'oah_session'
const encoder = new TextEncoder()

function bytesToHex(bytes) {
  let result = ''
  for (const byte of bytes) {
    result += byte.toString(16).padStart(2, '0')
  }
  return result
}

function randomToken() {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
}

export function assertValidWorkerPasswordHash(encoded) {
  // The Worker relies on Web Crypto PBKDF2. Legacy Node scrypt hashes must be
  // regenerated with npm run hash-password before deploying.
  assertValidPbkdf2Hash(encoded)
}

export async function verifyPassword(password, encodedHash) {
  return verifyPasswordPbkdf2(password, encodedHash)
}

export async function hashSessionToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token))
  return bytesToHex(new Uint8Array(digest))
}

export async function hashRateLimitKey(scope, clientAddress) {
  return hashSessionToken(`rate-limit:${scope}:${clientAddress}`)
}

export async function createSessionCredentials() {
  const token = randomToken()
  return {
    token,
    tokenHash: await hashSessionToken(token),
    csrfToken: randomToken(),
  }
}

export function safeEqualText(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return difference === 0
}

export function parseCookies(header) {
  const cookies = {}
  if (typeof header !== 'string') return cookies
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1) continue
    const name = part.slice(0, separator).trim()
    if (!name) continue
    const rawValue = part.slice(separator + 1).trim()
    try {
      cookies[name] = decodeURIComponent(rawValue)
    } catch {
      cookies[name] = rawValue
    }
  }
  return cookies
}

export function sessionCookie(token, maxAgeSeconds, secure) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function clearSessionCookie(secure) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}
