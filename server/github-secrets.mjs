import blake from 'blakejs/blake2b.js'
import nacl from 'tweetnacl'

const SECRET_VALUE_MAX_LENGTH = 4096
const PUBLIC_KEY_BASE64_PATTERN = /^[A-Za-z0-9+/]{43}=$/

export const GITHUB_MODEL_KEY_SECRET_NAME = 'OPEN_AGENT_HUB_MODEL_KEY'

function decodeBase64(value) {
  if (typeof value !== 'string' || !PUBLIC_KEY_BASE64_PATTERN.test(value.trim())) {
    return null
  }
  let binary
  try {
    binary = atob(value.trim())
  } catch {
    return null
  }
  if (binary.length !== nacl.box.publicKeyLength) return null
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function encodeBase64(bytes) {
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

export function isValidActionsSecretValue(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= SECRET_VALUE_MAX_LENGTH &&
    !/[\s\u0000-\u001f\u007f]/.test(value)
  )
}

export function decodeActionsPublicKey(value) {
  return decodeBase64(value)
}

/**
 * Encrypts a GitHub Actions secret with libsodium crypto_box_seal-compatible
 * sealed-box encryption. The plaintext and sealed bytes never leave this
 * module's callers; the caller sends only the base64 encrypted value.
 */
export function encryptActionsSecret(plaintext, publicKey) {
  if (!isValidActionsSecretValue(plaintext)) {
    throw new Error('Secret value is invalid.')
  }
  const recipientPublicKey = decodeBase64(publicKey)
  if (!recipientPublicKey) {
    throw new Error('GitHub Actions public key is invalid.')
  }
  const ephemeral = nacl.box.keyPair()
  try {
    const nonceState = blake.blake2bInit(nacl.box.nonceLength, null)
    blake.blake2bUpdate(nonceState, ephemeral.publicKey)
    blake.blake2bUpdate(nonceState, recipientPublicKey)
    const nonce = blake.blake2bFinal(nonceState)
    const message = new TextEncoder().encode(plaintext)
    const boxed = nacl.box(message, nonce, recipientPublicKey, ephemeral.secretKey)
    const sealed = new Uint8Array(ephemeral.publicKey.length + boxed.length)
    sealed.set(ephemeral.publicKey)
    sealed.set(boxed, ephemeral.publicKey.length)
    return encodeBase64(sealed)
  } finally {
    ephemeral.secretKey.fill(0)
  }
}
