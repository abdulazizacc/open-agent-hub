import { createHmac, timingSafeEqual } from 'node:crypto'

export function createExecutionCallbackToken(payload, secret) {
  const message = JSON.stringify(payload)
  const signature = createHmac('sha256', secret).update(message).digest('base64url')
  return `${message}.${signature}`
}

export function verifyExecutionCallback(token, expectedPayload, secret, now = Date.now()) {
  if (typeof token !== 'string') return false
  const separator = token.lastIndexOf('.')
  if (separator < 0) return false
  const message = token.slice(0, separator)
  const signature = token.slice(separator + 1)
  let expectedSignature
  try {
    expectedSignature = createHmac('sha256', secret).update(message).digest('base64url')
  } catch {
    return false
  }
  const provided = Buffer.from(signature)
  const expected = Buffer.from(expectedSignature)
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return false
  }
  let actual
  try {
    actual = JSON.parse(message)
  } catch {
    return false
  }
  if (JSON.stringify(actual) !== JSON.stringify(expectedPayload)) return false
  if (typeof actual.expiresAt !== 'number' || actual.expiresAt <= now) return false
  return true
}
