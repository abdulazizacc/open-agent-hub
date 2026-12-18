import { generateKeyPairSync, verify as verifySignature } from 'node:crypto'
import { createServer } from 'node:http'

export function createTestGitHubKeyPair(format = 'pkcs1') {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return {
    privateKeyPem: privateKey
      .export({ type: format === 'pkcs8' ? 'pkcs8' : 'pkcs1', format: 'pem' })
      .toString(),
    publicKey,
  }
}

export const MOCK_GITHUB_CONFIG = {
  appId: '123456',
  clientId: 'Iv1.test-client-id',
  clientSecret: 'test-client-secret-do-not-leak',
  slug: 'open-agent-hub-test',
}

export const MOCK_GITHUB_SECRETS = {
  userToken: 'github-user-access-token-secret',
  installationToken: 'github-installation-access-token-secret',
}

export const MOCK_GITHUB_REPOSITORIES = [
  {
    id: 101,
    name: 'hello-world',
    owner: { login: 'octocat' },
    full_name: 'octocat/hello-world',
    private: false,
    visibility: 'public',
    default_branch: 'main',
    html_url: 'https://github.com/octocat/hello-world',
  },
  {
    id: 102,
    name: 'private-notes',
    owner: { login: 'octocat' },
    full_name: 'octocat/private-notes',
    private: true,
    visibility: 'private',
    default_branch: 'develop',
    html_url: 'https://github.com/octocat/private-notes',
  },
  {
    id: 103,
    name: 'internal-tools',
    owner: { login: 'acme-org' },
    full_name: 'acme-org/internal-tools',
    private: true,
    visibility: 'internal',
    default_branch: 'trunk',
    html_url: 'https://github.com/acme-org/internal-tools',
  },
]

function jsonResult(status, payload, extraHeaders = {}) {
  return {
    status,
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify(payload),
  }
}

function emptyResult(status, extraHeaders = {}) {
  return { status, headers: extraHeaders, body: '' }
}

function parseJwt(token, publicKey) {
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error('Malformed JWT.')
  const [encodedHeader, encodedPayload, encodedSignature] = parts
  const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'))
  const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'))
  const valid = verifySignature(
    'RSA-SHA256',
    Buffer.from(`${encodedHeader}.${encodedPayload}`),
    publicKey,
    Buffer.from(encodedSignature, 'base64url'),
  )
  if (!valid) throw new Error('Invalid JWT signature.')
  return { header, payload }
}

export function createMockGitHub({ publicKey } = {}) {
  const state = {
    installation: {
      id: 4242,
      account: { login: 'octocat', type: 'User' },
    },
    installations: null,
    appInstallations: [],
    listInstallationsStatus: null,
    repositories: MOCK_GITHUB_REPOSITORIES.map((repository) => ({ ...repository })),
    oauthCode: 'valid-oauth-code',
    oauthFail: false,
    userInstallationsFail: false,
    accessTokenStatus: null,
    listRepositoriesStatus: null,
    calls: {
      tokenExchange: [],
      userInstallations: [],
      revocations: [],
      accessTokens: [],
      listInstallations: [],
      listRepositories: [],
    },
    lastJwt: null,
    lastJwtPayload: null,
  }

  function headerValue(headers, name) {
    const normalized = new Headers(headers)
    return normalized.get(name)
  }

  async function handle(request) {
    const url = new URL(request.url, 'https://mock-github.invalid')
    const method = (request.method ?? 'GET').toUpperCase()
    const body = typeof request.body === 'string' ? request.body : ''
    const pathname = url.pathname

    if (method === 'POST' && pathname === '/login/oauth/access_token') {
      const params = new URLSearchParams(body)
      const recorded = {
        clientId: params.get('client_id'),
        clientSecret: params.get('client_secret'),
        code: params.get('code'),
        redirectUri: params.get('redirect_uri'),
        codeVerifier: params.get('code_verifier'),
      }
      state.calls.tokenExchange.push(recorded)
      if (
        state.oauthFail ||
        recorded.code !== state.oauthCode ||
        recorded.clientId !== MOCK_GITHUB_CONFIG.clientId ||
        recorded.clientSecret !== MOCK_GITHUB_CONFIG.clientSecret ||
        !recorded.codeVerifier
      ) {
        return jsonResult(200, { error: 'bad_verification_code' })
      }
      return jsonResult(200, {
        access_token: MOCK_GITHUB_SECRETS.userToken,
        token_type: 'bearer',
      })
    }

    if (method === 'GET' && pathname === '/user/installations') {
      const auth = headerValue(request.headers, 'authorization')
      state.calls.userInstallations.push({ auth, page: url.searchParams.get('page') })
      if (auth !== `Bearer ${MOCK_GITHUB_SECRETS.userToken}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      if (state.userInstallationsFail) {
        return jsonResult(500, { message: 'GitHub unavailable' })
      }
      const installations = state.installations ?? [state.installation]
      return jsonResult(200, {
        total_count: installations.length,
        installations,
      })
    }

    if (
      method === 'DELETE' &&
      pathname === `/applications/${encodeURIComponent(MOCK_GITHUB_CONFIG.clientId)}/token`
    ) {
      const auth = headerValue(request.headers, 'authorization')
      let revokedToken = null
      try {
        revokedToken = JSON.parse(body).access_token
      } catch {
        revokedToken = null
      }
      state.calls.revocations.push({ auth, revokedToken })
      const expectedBasic = Buffer.from(
        `${MOCK_GITHUB_CONFIG.clientId}:${MOCK_GITHUB_CONFIG.clientSecret}`,
      ).toString('base64')
      if (auth !== `Basic ${expectedBasic}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      return emptyResult(204)
    }

    if (method === 'GET' && pathname === '/app/installations') {
      const auth = headerValue(request.headers, 'authorization')
      if (headerValue(request.headers, 'user-agent') !== 'open-agent-hub') {
        return jsonResult(403, { message: 'User-Agent required' })
      }
      const page = Number(url.searchParams.get('page') ?? '1')
      const perPage = Number(url.searchParams.get('per_page') ?? '30')
      const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : ''
      let decoded = null
      try {
        decoded = parseJwt(token, publicKey)
      } catch {
        decoded = null
      }
      state.calls.listInstallations.push({
        authorization: auth,
        decoded,
        page,
        perPage,
      })
      state.lastJwt = token
      state.lastJwtPayload = decoded?.payload ?? null
      if (!decoded) return jsonResult(401, { message: 'A JSON web token could not be decoded' })
      if (state.listInstallationsStatus) {
        return jsonResult(state.listInstallationsStatus, { message: 'Mock failure' })
      }
      const start = (page - 1) * perPage
      return jsonResult(200, state.appInstallations.slice(start, start + perPage))
    }

    const accessTokenMatch = pathname.match(/^\/app\/installations\/(\d+)\/access_tokens$/)
    if (method === 'POST' && accessTokenMatch) {
      const auth = headerValue(request.headers, 'authorization')
      const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : ''
      let decoded = null
      try {
        decoded = parseJwt(token, publicKey)
      } catch {
        decoded = null
      }
      state.calls.accessTokens.push({
        installationId: accessTokenMatch[1],
        authorization: auth,
        decoded,
      })
      state.lastJwt = token
      state.lastJwtPayload = decoded?.payload ?? null
      if (!decoded) return jsonResult(401, { message: 'A JSON web token could not be decoded' })
      if (Number(accessTokenMatch[1]) !== Number(state.installation.id)) {
        return jsonResult(404, { message: 'Not Found' })
      }
      if (state.accessTokenStatus) {
        return jsonResult(state.accessTokenStatus, { message: 'Mock failure' })
      }
      return jsonResult(201, {
        token: MOCK_GITHUB_SECRETS.installationToken,
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      })
    }

    if (method === 'GET' && pathname === '/installation/repositories') {
      const auth = headerValue(request.headers, 'authorization')
      const page = Number(url.searchParams.get('page') ?? '1')
      const perPage = Number(url.searchParams.get('per_page') ?? '30')
      state.calls.listRepositories.push({ auth, page, perPage })
      if (auth !== `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      if (state.listRepositoriesStatus) {
        return jsonResult(state.listRepositoriesStatus, { message: 'Mock failure' })
      }
      const start = (page - 1) * perPage
      const repositories = state.repositories.slice(start, start + perPage)
      return jsonResult(200, {
        total_count: state.repositories.length,
        repositories,
      })
    }

    return jsonResult(404, { message: 'Mock endpoint not found' })
  }

  async function fetchImpl(input, init = {}) {
    const url = typeof input === 'string' ? input : input.url
    const result = await handle({
      url,
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      body: typeof init.body === 'string' ? init.body : '',
    })
    return new Response(result.status === 204 ? null : result.body, {
      status: result.status,
      headers: result.headers,
    })
  }

  return { state, handle, fetchImpl }
}

export async function startMockGitHubHttpServer(mock) {
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const result = await mock.handle({
      url: req.url ?? '/',
      method: req.method ?? 'GET',
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    })
    res.writeHead(result.status, result.headers)
    res.end(result.status === 204 ? undefined : result.body)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`
  return {
    baseUrl,
    async close() {
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
