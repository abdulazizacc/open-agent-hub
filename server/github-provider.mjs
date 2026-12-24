import {
  decodeActionsPublicKey,
  encryptActionsSecret,
  isValidActionsSecretValue,
} from './github-secrets.mjs'
import { parseRepositoryCoordinates } from './repository-policy.mjs'

const DEFAULT_API_BASE_URL = 'https://api.github.com'
const DEFAULT_WEB_BASE_URL = 'https://github.com'
const GITHUB_API_VERSION = '2026-03-10'
const GITHUB_USER_AGENT = 'open-agent-hub'
const REQUEST_TIMEOUT_MS = 15_000
const MAX_INSTALLATION_PAGES = 20
const MAX_REPOSITORY_PAGES = 50
const REPOSITORY_PART_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/
const BRANCH_PATTERN = /^[^\s]+$/

const encoder = new TextEncoder()

export class GitHubProviderError extends Error {
  constructor(code, message) {
    super(message || 'GitHub request failed.')
    this.name = 'GitHubProviderError'
    this.code = code
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function base64UrlEncode(bytes) {
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64EncodeText(value) {
  const bytes = encoder.encode(value)
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

function decodeBase64(value) {
  const normalized = value.replace(/\s+/g, '')
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    throw new Error('Invalid base64 data.')
  }
  const binary = atob(normalized)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function derLength(length) {
  if (length < 0x80) return Uint8Array.of(length)
  if (length <= 0xff) return Uint8Array.of(0x81, length)
  if (length <= 0xffff) return Uint8Array.of(0x82, length >> 8, length & 0xff)
  return Uint8Array.of(
    0x83,
    (length >> 16) & 0xff,
    (length >> 8) & 0xff,
    length & 0xff,
  )
}

function concatBytes(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function derElement(tag, content) {
  return concatBytes(Uint8Array.of(tag), derLength(content.length), content)
}

function wrapPkcs1InPkcs8(pkcs1) {
  // Web Crypto imports PKCS#8. GitHub App keys are commonly downloaded as
  // PKCS#1 ("BEGIN RSA PRIVATE KEY"), so wrap them in a PKCS#8 container.
  const version = Uint8Array.of(0x02, 0x01, 0x00)
  const rsaEncryptionAlgorithm = Uint8Array.of(
    0x30,
    0x0d,
    0x06,
    0x09,
    0x2a,
    0x86,
    0x48,
    0x86,
    0xf7,
    0x0d,
    0x01,
    0x01,
    0x01,
    0x05,
    0x00,
  )
  return derElement(
    0x30,
    concatBytes(version, rsaEncryptionAlgorithm, derElement(0x04, pkcs1)),
  )
}

function parsePrivateKeyPem(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('GitHub App private key is missing.')
  }
  const normalized = raw.trim().replace(/\\n/g, '\n')
  const match = normalized.match(
    /-----BEGIN ([A-Z ]+)-----([\s\S]+?)-----END ([A-Z ]+)-----/,
  )
  if (!match || match[1] !== match[3]) {
    throw new Error('GitHub App private key must be a PEM encoded RSA key.')
  }
  const label = match[1]
  if (label !== 'PRIVATE KEY' && label !== 'RSA PRIVATE KEY') {
    throw new Error('GitHub App private key must be an RSA private key in PEM format.')
  }
  const der = decodeBase64(match[2])
  return label === 'RSA PRIVATE KEY' ? wrapPkcs1InPkcs8(der) : der
}

function normalizeBaseUrl(value, fallback) {
  const candidate = typeof value === 'string' && value.trim() ? value.trim() : fallback
  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error('GitHub base URL is invalid.')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('GitHub base URL must use http or https.')
  }
  return parsed.toString().replace(/\/+$/, '')
}

function readEnvString(env, key) {
  const value = env?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

async function sha256Base64Url(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value))
  return base64UrlEncode(new Uint8Array(digest))
}

export function createGitHubStateToken() {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))
}

export async function createGitHubPkcePair() {
  const verifier = createGitHubStateToken()
  const challenge = await sha256Base64Url(verifier)
  return { verifier, challenge }
}

function normalizeInstallation(raw) {
  if (!isRecord(raw)) {
    throw new GitHubProviderError(
      'invalid_github_response',
      'GitHub returned invalid installation data.',
    )
  }
  const id = raw.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
    throw new GitHubProviderError(
      'invalid_github_response',
      'GitHub returned invalid installation data.',
    )
  }
  const account = isRecord(raw.account) ? raw.account : null
  const login =
    account && typeof account.login === 'string' ? account.login.trim() : ''
  if (!REPOSITORY_PART_PATTERN.test(login) || login === '.' || login === '..') {
    throw new GitHubProviderError(
      'invalid_github_response',
      'GitHub returned invalid installation data.',
    )
  }
  const rawType =
    account && typeof account.type === 'string' ? account.type.trim() : ''
  const accountType = /^[A-Za-z ]{1,32}$/.test(rawType) ? rawType : 'User'
  const suspendedAt = raw.suspended_at ?? null
  if (suspendedAt !== null && (typeof suspendedAt !== 'string' || !suspendedAt.trim())) {
    throw new GitHubProviderError(
      'invalid_github_response',
      'GitHub returned invalid installation data.',
    )
  }
  return {
    installationId: String(id),
    accountLogin: login,
    accountType,
    suspendedAt,
  }
}

function normalizeRepository(raw) {
  if (!isRecord(raw)) {
    throw new GitHubProviderError(
      'invalid_github_response',
      'GitHub returned invalid repository data.',
    )
  }
  const id = raw.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
    throw new GitHubProviderError(
      'invalid_github_response',
      'GitHub returned invalid repository data.',
    )
  }
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  const owner =
    isRecord(raw.owner) && typeof raw.owner.login === 'string'
      ? raw.owner.login.trim()
      : ''
  const defaultBranch =
    typeof raw.default_branch === 'string' ? raw.default_branch.trim() : ''

  if (
    !REPOSITORY_PART_PATTERN.test(name) ||
    name === '.' ||
    name === '..' ||
    !REPOSITORY_PART_PATTERN.test(owner) ||
    owner === '.' ||
    owner === '..'
  ) {
    throw new GitHubProviderError(
      'invalid_github_response',
      'GitHub returned invalid repository data.',
    )
  }
  if (
    !defaultBranch ||
    defaultBranch.length > 100 ||
    !BRANCH_PATTERN.test(defaultBranch) ||
    defaultBranch.includes('..') ||
    defaultBranch.startsWith('-') ||
    defaultBranch.endsWith('/')
  ) {
    throw new GitHubProviderError(
      'invalid_github_response',
      'GitHub returned an invalid default branch.',
    )
  }

  let visibility = raw.visibility
  if (visibility !== 'public' && visibility !== 'private' && visibility !== 'internal') {
    visibility = raw.private === true ? 'private' : 'public'
  }

  return {
    id,
    name,
    owner,
    fullName: `${owner}/${name}`,
    htmlUrl: `https://github.com/${owner}/${name}`,
    visibility,
    defaultBranch,
  }
}

export function githubRepositoryToProjectCandidate(repository) {
  let name = repository.name
  if (name.length < 2 || name.length > 80) {
    name =
      repository.fullName.length <= 80 && repository.fullName.length >= 2
        ? repository.fullName
        : repository.fullName.slice(0, 80)
  }
  return {
    name,
    repositoryUrl: repository.htmlUrl,
    defaultBranch: repository.defaultBranch,
    checksCommand: '',
  }
}

/**
 * Provider boundary for GitHub repository access.
 *
 * The rest of the server only calls the methods on this object. A future
 * provider (different host, GitLab, etc.) can implement the same contract
 * without exposing credentials to routes or the browser.
 */
export function createGitHubProvider(config, options = {}) {
  const appId = String(config?.appId ?? '').trim()
  const clientId = String(config?.clientId ?? '').trim()
  const clientSecret = String(config?.clientSecret ?? '').trim()
  const slug = String(config?.slug ?? '').trim()
  if (!/^\d+$/.test(appId)) {
    throw new Error('GitHub App ID must be numeric.')
  }
  if (!/^[A-Za-z0-9._-]{1,200}$/.test(clientId)) {
    throw new Error('GitHub App client ID is invalid.')
  }
  if (!clientSecret || /[\r\n]/.test(clientSecret)) {
    throw new Error('GitHub App client secret is invalid.')
  }
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,98}[A-Za-z0-9])?$/.test(slug)) {
    throw new Error('GitHub App slug is invalid.')
  }

  const privateKeyDer = parsePrivateKeyPem(config?.privateKey)
  const apiBaseUrl = normalizeBaseUrl(config?.apiBaseUrl, DEFAULT_API_BASE_URL)
  const webBaseUrl = normalizeBaseUrl(config?.webBaseUrl, DEFAULT_WEB_BASE_URL)
  const now = options.now ?? (() => Date.now())
  const fetchImpl =
    options.fetch ??
    ((input, init) => {
      return globalThis.fetch(input, init)
    })

  let signingKeyPromise = null

  async function getSigningKey() {
    if (!signingKeyPromise) {
      signingKeyPromise = crypto.subtle
        .importKey(
          'pkcs8',
          privateKeyDer,
          { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
          false,
          ['sign'],
        )
        .catch(() => {
          signingKeyPromise = null
          throw new GitHubProviderError(
            'github_app_key_invalid',
            'The GitHub App private key could not be loaded.',
          )
        })
    }
    return signingKeyPromise
  }

  async function request(url, init = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal })
    } catch {
      throw new GitHubProviderError('github_unreachable', 'Could not reach GitHub.')
    } finally {
      clearTimeout(timer)
    }
  }

  async function readJson(response) {
    try {
      const text = await response.text()
      if (!text) return null
      return JSON.parse(text)
    } catch {
      return null
    }
  }

  function apiHeaders(token, extraHeaders = {}) {
    return {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
      'User-Agent': GITHUB_USER_AGENT,
      ...extraHeaders,
    }
  }

  async function createAppJwt() {
    const key = await getSigningKey()
    const issuedAt = Math.floor(now() / 1000)
    const header = base64UrlEncode(
      encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
    )
    const payload = base64UrlEncode(
      encoder.encode(
        JSON.stringify({
          iat: issuedAt - 60,
          exp: issuedAt + 540,
          iss: appId,
        }),
      ),
    )
    const unsigned = `${header}.${payload}`
    let signature
    try {
      const signed = await crypto.subtle.sign(
        'RSASSA-PKCS1-v1_5',
        key,
        encoder.encode(unsigned),
      )
      signature = new Uint8Array(signed)
    } catch {
      throw new GitHubProviderError(
        'github_app_key_invalid',
        'The GitHub App private key could not sign a request.',
      )
    }
    return `${unsigned}.${base64UrlEncode(signature)}`
  }

  async function listInstallations() {
    const jwt = await createAppJwt()
    const installations = []

    for (let page = 1; page <= MAX_INSTALLATION_PAGES; page += 1) {
      const response = await request(
        `${apiBaseUrl}/app/installations?per_page=100&page=${page}`,
        { headers: apiHeaders(jwt) },
      )
      const payload = await readJson(response)
      if (!response.ok || !Array.isArray(payload)) {
        throw new GitHubProviderError(
          'github_api_failed',
          'GitHub could not list App installations.',
        )
      }
      for (const rawInstallation of payload) {
        installations.push(normalizeInstallation(rawInstallation))
      }
      if (payload.length < 100) return installations
    }

    return installations
  }

  async function revokeUserToken(accessToken) {
    try {
      const basic = base64EncodeText(`${clientId}:${clientSecret}`)
      await request(
        `${apiBaseUrl}/applications/${encodeURIComponent(clientId)}/token`,
        {
          method: 'DELETE',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Basic ${basic}`,
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': GITHUB_API_VERSION,
            'User-Agent': GITHUB_USER_AGENT,
          },
          body: JSON.stringify({ access_token: accessToken }),
        },
      )
    } catch {
      // The token is discarded locally even if GitHub cannot be reached.
    }
  }

  async function verifyInstallation({ code, codeVerifier, redirectUri, installationId }) {
    if (
      typeof code !== 'string' ||
      !code ||
      code.length > 512 ||
      typeof codeVerifier !== 'string' ||
      !codeVerifier ||
      codeVerifier.length > 256 ||
      typeof redirectUri !== 'string' ||
      !redirectUri ||
      typeof installationId !== 'string' ||
      !/^\d{1,30}$/.test(installationId)
    ) {
      throw new GitHubProviderError(
        'oauth_exchange_failed',
        'GitHub authorization response is invalid.',
      )
    }

    const tokenResponse = await request(`${webBaseUrl}/login/oauth/access_token`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': GITHUB_USER_AGENT,
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }).toString(),
    })
    const tokenPayload = await readJson(tokenResponse)
    const accessToken = isRecord(tokenPayload) ? tokenPayload.access_token : null
    if (
      !tokenResponse.ok ||
      typeof accessToken !== 'string' ||
      !accessToken ||
      (isRecord(tokenPayload) && typeof tokenPayload.error === 'string')
    ) {
      const upstreamDetail = isRecord(tokenPayload)
      ? typeof tokenPayload.error === 'string'
        ? tokenPayload.error
        : typeof tokenPayload.message === 'string'
          ? tokenPayload.message
          : null
      : null
      console.warn('GitHub token exchange failed', {
        status: tokenResponse.status,
        detail: upstreamDetail,
      })
      throw new GitHubProviderError(
        'oauth_exchange_failed',
        'GitHub could not complete user authorization.',
      )
    }

    try {
      let matchedInstallation = null
      for (let page = 1; page <= MAX_INSTALLATION_PAGES; page += 1) {
        const response = await request(
          `${apiBaseUrl}/user/installations?per_page=100&page=${page}`,
          { headers: apiHeaders(accessToken) },
        )
        const payload = await readJson(response)
        if (!response.ok || !isRecord(payload) || !Array.isArray(payload.installations)) {
          throw new GitHubProviderError(
            'user_token_failed',
            'GitHub could not verify the authorizing user.',
          )
        }
        for (const item of payload.installations) {
          if (
            isRecord(item) &&
            typeof item.id === 'number' &&
            String(item.id) === installationId
          ) {
            const account = isRecord(item.account) ? item.account : null
            const login =
              account && typeof account.login === 'string'
                ? account.login.trim()
                : ''
            if (!REPOSITORY_PART_PATTERN.test(login) || login === '.' || login === '..') {
              throw new GitHubProviderError(
                'invalid_github_response',
                'GitHub returned invalid installation data.',
              )
            }
            const rawType =
              account && typeof account.type === 'string' ? account.type.trim() : ''
            const accountType = /^[A-Za-z ]{1,32}$/.test(rawType) ? rawType : 'User'
            matchedInstallation = {
              installationId,
              accountLogin: login,
              accountType,
            }
            break
          }
        }
        if (matchedInstallation || payload.installations.length < 100) break
      }

      if (!matchedInstallation) {
        throw new GitHubProviderError(
          'installation_not_authorized',
          'The GitHub installation is not available to the authorized GitHub account.',
        )
      }
      return matchedInstallation
    } finally {
      await revokeUserToken(accessToken)
    }
  }

  async function createInstallationToken(installationId) {
    if (typeof installationId !== 'string' || !/^\d{1,30}$/.test(installationId)) {
      throw new GitHubProviderError(
        'installation_unavailable',
        'The GitHub App installation is invalid.',
      )
    }
    const jwt = await createAppJwt()
    const response = await request(
      `${apiBaseUrl}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      {
        method: 'POST',
        headers: apiHeaders(jwt, { 'Content-Type': 'application/json' }),
        body: '{}',
      },
    )
    if (response.status === 404 || response.status === 422) {
      throw new GitHubProviderError(
        'installation_unavailable',
        'The GitHub App installation is no longer available.',
      )
    }
    const payload = await readJson(response)
    const token = isRecord(payload) ? payload.token : null
    if (!response.ok || typeof token !== 'string' || !token) {
      throw new GitHubProviderError(
        'github_api_failed',
        'GitHub could not create an installation token.',
      )
    }
    return token
  }

  async function createRepositoryToken({ owner, repo }) {
    const coordinates = parseRepositoryCoordinates(
      typeof owner === 'string' && typeof repo === 'string' ? `${owner}/${repo}` : '',
    )
    if (!coordinates) {
      throw new GitHubProviderError(
        'invalid_github_response',
        'Repository coordinates are invalid.',
      )
    }
    const targetFullNameLower = `${coordinates.owner}/${coordinates.repo}`.toLowerCase()
    const installationId = await requireActiveInstallationId()
    // Keep the broad installation token strictly local; only the scoped token
    // returned by this method is ever exposed to callers.
    const installationToken = await createInstallationToken(installationId)
    const repositoryResponse = await request(
      `${apiBaseUrl}/repos/${encodeURIComponent(coordinates.owner)}/${encodeURIComponent(coordinates.repo)}`,
      { headers: apiHeaders(installationToken) },
    )
    if (repositoryResponse.status === 401) {
      throw new GitHubProviderError(
        'installation_unavailable',
        'The GitHub App installation is no longer available.',
      )
    }
    if (repositoryResponse.status === 404) {
      throw new GitHubProviderError(
        'github_repository_not_found',
        'The GitHub repository is not available to the GitHub App installation.',
      )
    }
    const repositoryPayload = await readJson(repositoryResponse)
    if (!repositoryResponse.ok || !isRecord(repositoryPayload)) {
      throw new GitHubProviderError(
        'github_api_failed',
        'GitHub could not read the repository.',
      )
    }
    const repositoryId = repositoryPayload.id
    const returnedFullName =
      typeof repositoryPayload.full_name === 'string'
        ? repositoryPayload.full_name.trim()
        : ''
    if (
      typeof repositoryId !== 'number' ||
      !Number.isSafeInteger(repositoryId) ||
      repositoryId <= 0 ||
      !returnedFullName ||
      returnedFullName.toLowerCase() !== targetFullNameLower
    ) {
      throw new GitHubProviderError(
        'invalid_github_response',
        'GitHub returned invalid repository data.',
      )
    }

    const jwt = await createAppJwt()
    const scopedResponse = await request(
      `${apiBaseUrl}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      {
        method: 'POST',
        headers: apiHeaders(jwt, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          repository_ids: [repositoryId],
          permissions: { contents: 'write', pull_requests: 'write' },
        }),
      },
    )
    if (scopedResponse.status === 404 || scopedResponse.status === 422) {
      throw new GitHubProviderError(
        'installation_unavailable',
        'The GitHub App installation is no longer available.',
      )
    }
    const scopedPayload = await readJson(scopedResponse)
    const token = isRecord(scopedPayload) ? scopedPayload.token : null
    if (!scopedResponse.ok || typeof token !== 'string' || !token) {
      throw new GitHubProviderError(
        'github_api_failed',
        'GitHub could not create a repository-scoped installation token.',
      )
    }
    if (
      isRecord(scopedPayload) &&
      Array.isArray(scopedPayload.repositories) &&
      !scopedPayload.repositories.some(
        (entry) => isRecord(entry) && entry.id === repositoryId,
      )
    ) {
      throw new GitHubProviderError(
        'invalid_github_response',
        'GitHub returned an invalid repository-scoped token response.',
      )
    }
    const expiresAt =
      isRecord(scopedPayload) &&
      typeof scopedPayload.expires_at === 'string' &&
      scopedPayload.expires_at
        ? scopedPayload.expires_at
        : null
    return {
      token,
      expiresAt,
      repository: returnedFullName,
      repositoryId,
      permissions: { contents: 'write', pull_requests: 'write' },
    }
  }

  async function listRepositories({ installationId }) {
    const installationToken = await createInstallationToken(installationId)
    const repositories = []

    for (let page = 1; page <= MAX_REPOSITORY_PAGES; page += 1) {
      const response = await request(
        `${apiBaseUrl}/installation/repositories?per_page=100&page=${page}`,
        { headers: apiHeaders(installationToken) },
      )
      if (response.status === 404 || response.status === 401) {
        throw new GitHubProviderError(
          'installation_unavailable',
          'The GitHub App installation is no longer available.',
        )
      }
      const payload = await readJson(response)
      if (!response.ok || !isRecord(payload) || !Array.isArray(payload.repositories)) {
        throw new GitHubProviderError(
          'github_api_failed',
          'GitHub could not list repositories for this installation.',
        )
      }
      for (const rawRepository of payload.repositories) {
        repositories.push(normalizeRepository(rawRepository))
      }
      if (payload.repositories.length < 100) {
        return repositories
      }
    }

    throw new GitHubProviderError(
      'github_too_many_repositories',
      'This GitHub App installation has too many repositories to list at once.',
    )
  }

  async function requireActiveInstallationId() {
    const installations = await listInstallations()
    const active = installations.filter((installation) => installation.suspendedAt == null)
    if (active.length !== 1) {
      throw new GitHubProviderError(
        'installation_unavailable',
        'The GitHub App installation is no longer available.',
      )
    }
    return active[0].installationId
  }

  async function listWorkflows({ owner, repo }) {
    if (typeof owner !== 'string' || !owner || typeof repo !== 'string' || !repo) {
      throw new GitHubProviderError(
        'invalid_github_response',
        'Repository coordinates are invalid.',
      )
    }
    const installationId = await requireActiveInstallationId()
    const installationToken = await createInstallationToken(installationId)
    const response = await request(
      `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows?per_page=100`,
      { headers: apiHeaders(installationToken) },
    )
    if (response.status === 404 || response.status === 401) {
      throw new GitHubProviderError(
        'installation_unavailable',
        'The GitHub App installation is no longer available.',
      )
    }
    const payload = await readJson(response)
    if (!response.ok || !isRecord(payload) || !Array.isArray(payload.workflows)) {
      throw new GitHubProviderError(
        'github_api_failed',
        'GitHub could not list repository workflows.',
      )
    }
    return payload.workflows.map((workflow) => ({
      id: String(workflow.id),
      name: typeof workflow.name === 'string' ? workflow.name : '',
      path: typeof workflow.path === 'string' ? workflow.path : '',
    }))
  }

  async function dispatchWorkflow({ owner, repo, workflowId, ref, inputs }) {
    if (
      typeof owner !== 'string' ||
      !owner ||
      typeof repo !== 'string' ||
      !repo ||
      typeof workflowId !== 'string' ||
      !workflowId ||
      typeof ref !== 'string' ||
      !ref ||
      !isRecord(inputs)
    ) {
      throw new GitHubProviderError(
        'invalid_github_response',
        'Workflow dispatch parameters are invalid.',
      )
    }
    const installationId = await requireActiveInstallationId()
    const installationToken = await createInstallationToken(installationId)
    const dispatchedAt = now()
    const response = await request(
      `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`,
      {
        method: 'POST',
        headers: apiHeaders(installationToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ref, inputs }),
      },
    )
    if (response.status === 401) {
      throw new GitHubProviderError(
        'installation_unavailable',
        'The GitHub App installation is no longer available.',
      )
    }
    if (response.status === 403) {
      throw new GitHubProviderError(
        'github_actions_forbidden',
        'The GitHub App installation is not allowed to dispatch workflows. It needs the Actions read and write permission.',
      )
    }
    if (response.status === 404) {
      throw new GitHubProviderError(
        'github_actions_workflow_missing',
        'The workflow or branch could not be found in the repository.',
      )
    }
    if (response.status === 422) {
      throw new GitHubProviderError(
        'github_actions_dispatch_rejected',
        'GitHub rejected the workflow dispatch. Check the workflow inputs and branch.',
      )
    }
    // The documented success response is 204 No Content. Some GitHub versions
    // and test doubles return the run identifiers as JSON instead.
    if (!response.ok && response.status !== 204) {
      throw new GitHubProviderError(
        'github_api_failed',
        `GitHub could not dispatch the workflow (status ${response.status}).`,
      )
    }
    const payload = await readJson(response)
    let runId = null
    let htmlUrl = null
    if (isRecord(payload)) {
      if (isRecord(payload.workflow_run)) {
        runId = payload.workflow_run.id ?? null
        if (typeof payload.workflow_run.html_url === 'string') {
          htmlUrl = payload.workflow_run.html_url
        }
      } else {
        runId = payload.workflow_run_id ?? null
        if (typeof payload.html_url === 'string') htmlUrl = payload.html_url
      }
    }
    if (!htmlUrl) {
      // A dispatch response carries no run identifiers, so resolve the newest
      // matching workflow_dispatch run. This is best effort: the workflow also
      // reports its own run URL through the callback.
      const resolved = await findDispatchedRunUrl({
        owner,
        repo,
        workflowId,
        installationToken,
        ref,
        since: dispatchedAt,
      })
      if (resolved) {
        if (runId === null || runId === undefined || runId === '') runId = resolved.id
        htmlUrl = resolved.htmlUrl
      }
    }
    return {
      id: runId === null || runId === undefined || runId === '' ? null : String(runId),
      htmlUrl: typeof htmlUrl === 'string' && htmlUrl ? htmlUrl : null,
    }
  }

  async function findDispatchedRunUrl({ owner, repo, workflowId, installationToken, ref, since }) {
    const attempts = 3
    const delayMs = 800
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
      let response
      try {
        response = await request(
          `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowId)}/runs?event=workflow_dispatch&per_page=20`,
          { headers: apiHeaders(installationToken) },
        )
      } catch {
        return null
      }
      if (!response.ok) return null
      const payload = await readJson(response)
      if (!isRecord(payload) || !Array.isArray(payload.workflow_runs)) return null
      let best = null
      for (const run of payload.workflow_runs) {
        if (!isRecord(run)) continue
        if (typeof run.head_branch === 'string' && run.head_branch && run.head_branch !== ref) {
          continue
        }
        const createdAt = typeof run.created_at === 'string' ? Date.parse(run.created_at) : NaN
        if (Number.isFinite(createdAt) && createdAt < since - 10_000) continue
        if (typeof run.html_url !== 'string' || !run.html_url) continue
        if (!best || !Number.isFinite(best.createdAt) || createdAt > best.createdAt) {
          best = { id: run.id ?? null, htmlUrl: run.html_url, createdAt }
        }
      }
      if (best) return best
    }
    return null
  }

  async function getWorkflowRun({ owner, repo, runId }) {
    if (
      typeof owner !== 'string' ||
      !owner ||
      typeof repo !== 'string' ||
      !repo ||
      typeof runId !== 'string' ||
      !/^\d{1,20}$/.test(runId)
    ) {
      throw new GitHubProviderError(
        'invalid_github_response',
        'Workflow run parameters are invalid.',
      )
    }
    const installationId = await requireActiveInstallationId()
    const installationToken = await createInstallationToken(installationId)
    const runPath = `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${encodeURIComponent(runId)}`
    const response = await request(runPath, { headers: apiHeaders(installationToken) })
    if (response.status === 401) {
      throw new GitHubProviderError(
        'installation_unavailable',
        'The GitHub App installation is no longer available.',
      )
    }
    if (response.status === 403) {
      throw new GitHubProviderError(
        'github_actions_forbidden',
        'The GitHub App installation is not allowed to read workflow runs. It needs the Actions read and write permission.',
      )
    }
    if (response.status === 404) {
      throw new GitHubProviderError(
        'github_run_not_found',
        'The GitHub Actions run could not be found.',
      )
    }
    const payload = await readJson(response)
    if (!response.ok || !isRecord(payload)) {
      throw new GitHubProviderError(
        'github_api_failed',
        'GitHub could not read the workflow run.',
      )
    }
    const result = {
      id: String(payload.id ?? runId),
      status: typeof payload.status === 'string' ? payload.status : '',
      conclusion: typeof payload.conclusion === 'string' ? payload.conclusion : null,
      htmlUrl: typeof payload.html_url === 'string' ? payload.html_url : null,
      started: false,
      failedSteps: [],
    }
    if (result.status === 'completed' && result.conclusion && result.conclusion !== 'success') {
      try {
        const jobsResponse = await request(
          `${runPath}/jobs?per_page=100`,
          { headers: apiHeaders(installationToken) },
        )
        if (jobsResponse.ok) {
          const jobsPayload = await readJson(jobsResponse)
          if (isRecord(jobsPayload) && Array.isArray(jobsPayload.jobs)) {
            for (const job of jobsPayload.jobs) {
              if (!isRecord(job) || !Array.isArray(job.steps)) continue
              if (job.steps.length > 0) result.started = true
              for (const step of job.steps) {
                if (
                  isRecord(step) &&
                  typeof step.name === 'string' &&
                  step.name &&
                  (step.conclusion === 'failure' || step.conclusion === 'timed_out')
                ) {
                  result.failedSteps.push(step.name)
                }
              }
            }
          }
        }
      } catch {
        // Job details are best effort; the run state is still reported.
      }
    }
    return result
  }

  function validateSecretRequest(owner, repo, secretName) {
    const validPart = (value) =>
      typeof value === 'string' &&
      REPOSITORY_PART_PATTERN.test(value) &&
      value !== '.' &&
      value !== '..'
    if (!validPart(owner) || !validPart(repo)) {
      throw new GitHubProviderError(
        'invalid_github_response',
        'Repository coordinates are invalid.',
      )
    }
    if (typeof secretName !== 'string' || !/^[A-Z][A-Z0-9_]{0,254}$/.test(secretName)) {
      throw new GitHubProviderError(
        'invalid_github_response',
        'The GitHub Actions secret name is invalid.',
      )
    }
  }

  function throwSecretPermissionError(status) {
    if (status === 403) {
      throw new GitHubProviderError(
        'github_secrets_permission_denied',
        'The GitHub App does not have permission to manage repository Actions secrets.',
      )
    }
    if (status === 401 || status === 404) {
      throw new GitHubProviderError(
        'installation_unavailable',
        'The GitHub App installation or repository is no longer available.',
      )
    }
    throw new GitHubProviderError(
      'github_api_failed',
      'GitHub could not update repository Actions secrets.',
    )
  }

  async function getActionsSecret({ owner, repo, secretName }) {
    validateSecretRequest(owner, repo, secretName)
    const installationId = await requireActiveInstallationId()
    const installationToken = await createInstallationToken(installationId)
    const response = await request(
      `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/secrets/${encodeURIComponent(secretName)}`,
      { headers: apiHeaders(installationToken) },
    )
    if (response.status === 404) return { configured: false }
    if (!response.ok) throwSecretPermissionError(response.status)
    const payload = await readJson(response)
    if (!isRecord(payload)) {
      throw new GitHubProviderError(
        'github_api_failed',
        'GitHub returned invalid repository secret metadata.',
      )
    }
    const updatedAt =
      typeof payload.updated_at === 'string' && payload.updated_at
        ? payload.updated_at
        : undefined
    return updatedAt ? { configured: true, updatedAt } : { configured: true }
  }

  async function getPullRequestState({ owner, repo, number }) {
    if (!Number.isInteger(number) || number < 1) {
      throw new GitHubProviderError('invalid_pull_request', 'The pull request number is invalid.')
    }
    const installationId = await requireActiveInstallationId()
    const installationToken = await createInstallationToken(installationId)
    const response = await request(
      `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`,
      { headers: apiHeaders(installationToken) },
    )
    const payload = await readJson(response)
    if (!response.ok || !isRecord(payload) || typeof payload.state !== 'string') {
      throw new GitHubProviderError('github_api_failed', 'GitHub could not read the pull request state.')
    }
    return payload.state
  }

  async function setActionsSecret({ owner, repo, secretName, value }) {
    validateSecretRequest(owner, repo, secretName)
    if (!isValidActionsSecretValue(value)) {
      throw new GitHubProviderError(
        'invalid_secret_value',
        'The model key is invalid.',
      )
    }
    const installationId = await requireActiveInstallationId()
    const installationToken = await createInstallationToken(installationId)
    const publicKeyResponse = await request(
      `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/secrets/public-key`,
      { headers: apiHeaders(installationToken) },
    )
    if (!publicKeyResponse.ok) throwSecretPermissionError(publicKeyResponse.status)
    const publicKeyPayload = await readJson(publicKeyResponse)
    if (!isRecord(publicKeyPayload)) {
      throw new GitHubProviderError(
        'github_api_failed',
        'GitHub returned an invalid Actions public key.',
      )
    }
    const keyId =
      typeof publicKeyPayload.key_id === 'string' && publicKeyPayload.key_id.length <= 256
        ? publicKeyPayload.key_id
        : ''
    const publicKey = decodeActionsPublicKey(publicKeyPayload.key)
    if (!keyId || !publicKey) {
      throw new GitHubProviderError(
        'github_api_failed',
        'GitHub returned an invalid Actions public key.',
      )
    }
    let encryptedValue
    try {
      encryptedValue = encryptActionsSecret(value, publicKeyPayload.key)
    } catch {
      throw new GitHubProviderError(
        'github_api_failed',
        'The repository secret could not be encrypted.',
      )
    }
    const response = await request(
      `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/secrets/${encodeURIComponent(secretName)}`,
      {
        method: 'PUT',
        headers: apiHeaders(installationToken, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({ encrypted_value: encryptedValue, key_id: keyId }),
      },
    )
    if (!response.ok) throwSecretPermissionError(response.status)
    return { configured: true }
  }

  async function deleteActionsSecret({ owner, repo, secretName }) {
    validateSecretRequest(owner, repo, secretName)
    const installationId = await requireActiveInstallationId()
    const installationToken = await createInstallationToken(installationId)
    const response = await request(
      `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/secrets/${encodeURIComponent(secretName)}`,
      {
        method: 'DELETE',
        headers: apiHeaders(installationToken),
      },
    )
    if (response.status === 204 || response.status === 404) {
      return { deleted: true }
    }
    if (!response.ok) throwSecretPermissionError(response.status)
    return { deleted: true }
  }

  function buildInstallUrl({ state }) {
    if (typeof state !== 'string' || !state) {
      throw new GitHubProviderError('invalid_state', 'GitHub connection state is invalid.')
    }
    return `${webBaseUrl}/apps/${encodeURIComponent(slug)}/installations/new?state=${encodeURIComponent(state)}`
  }

  function buildAuthorizeUrl({ state, codeChallenge, redirectUri }) {
    if (
      typeof state !== 'string' ||
      !state ||
      typeof codeChallenge !== 'string' ||
      !codeChallenge ||
      typeof redirectUri !== 'string' ||
      !redirectUri
    ) {
      throw new GitHubProviderError(
        'invalid_state',
        'GitHub authorization request is invalid.',
      )
    }
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    })
    return `${webBaseUrl}/login/oauth/authorize?${params.toString()}`
  }

  return {
    buildInstallUrl,
    buildAuthorizeUrl,
    listInstallations,
    verifyInstallation,
    listRepositories,
    listWorkflows,
    dispatchWorkflow,
    getWorkflowRun,
    createRepositoryToken,
    getPullRequestState,
    getActionsSecret,
    setActionsSecret,
    deleteActionsSecret,
  }
}

export function createGitHubProviderFromEnv(env, options = {}) {
  const appId = readEnvString(env, 'HUB_GITHUB_APP_ID')
  const clientId = readEnvString(env, 'HUB_GITHUB_CLIENT_ID')
  const clientSecret = readEnvString(env, 'HUB_GITHUB_CLIENT_SECRET')
  const privateKey = readEnvString(env, 'HUB_GITHUB_APP_PRIVATE_KEY')
  const slug = readEnvString(env, 'HUB_GITHUB_APP_SLUG')
  const apiBaseUrl = readEnvString(env, 'HUB_GITHUB_API_BASE_URL')
  const webBaseUrl = readEnvString(env, 'HUB_GITHUB_WEB_BASE_URL')

  if (!appId && !clientId && !clientSecret && !privateKey && !slug) {
    return null
  }
  if (!appId || !clientId || !clientSecret || !privateKey || !slug) {
    return null
  }
  try {
    return createGitHubProvider(
      { appId, clientId, clientSecret, privateKey, slug, apiBaseUrl, webBaseUrl },
      options,
    )
  } catch (error) {
    // Configuration errors from this module contain only generic validation
    // messages, never secret values, so this is safe for server-side logs.
    console.warn(
      'GitHub provider configuration is invalid:',
      error instanceof Error ? error.message : 'unknown error',
    )
    return null
  }
}
