import blake from 'blakejs/blake2b.js'
import { generateKeyPairSync, verify as verifySignature } from 'node:crypto'
import { createServer } from 'node:http'
import nacl from 'tweetnacl'

export function createTestActionsKeyPair(keyId = 'mock-actions-key-1') {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  const publicJwk = publicKey.export({ format: 'jwk' })
  const privateJwk = privateKey.export({ format: 'jwk' })
  const publicKeyRaw = Buffer.from(publicJwk.x, 'base64url')
  const privateKeyRaw = new Uint8Array(Buffer.from(privateJwk.d, 'base64url'))
  return {
    keyId,
    publicKeyBase64: publicKeyRaw.toString('base64'),
    decrypt(encryptedBase64) {
      const sealed = new Uint8Array(Buffer.from(encryptedBase64, 'base64'))
      if (sealed.length <= nacl.box.publicKeyLength) return null
      const ephemeralPublicKey = sealed.subarray(0, nacl.box.publicKeyLength)
      const boxed = sealed.subarray(nacl.box.publicKeyLength)
      const nonceState = blake.blake2bInit(nacl.box.nonceLength, null)
      blake.blake2bUpdate(nonceState, ephemeralPublicKey)
      blake.blake2bUpdate(nonceState, publicKeyRaw)
      const nonce = blake.blake2bFinal(nonceState)
      const opened = nacl.box.open(
        boxed,
        nonce,
        ephemeralPublicKey,
        privateKeyRaw,
      )
      return opened ? Buffer.from(opened).toString('utf8') : null
    },
  }
}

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

export function createMockGitHub({ publicKey, actionsKey } = {}) {
  const state = {
    actionsPublicKey: actionsKey
      ? { key_id: actionsKey.keyId, key: actionsKey.publicKeyBase64 }
      : null,
    actionsSecrets: {},
    actionsPublicKeyStatus: null,
    actionsPublicKeyStatusByRepo: {},
    actionsSecretStatus: null,
    actionsSecretStatusByRepo: {},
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
    workflows: [
      {
        id: 42,
        name: 'Open Agent Hub task runner',
        path: '.github/workflows/open-agent-hub.yml',
      },
    ],
    listWorkflowsStatus: null,
    dispatchStatus: null,
    listWorkflowRunsStatus: null,
    workflowRuns: {},
    workflowRunJobs: {},
    getWorkflowRunStatus: null,
    dispatchedRuns: [],
    calls: {
      tokenExchange: [],
      userInstallations: [],
      revocations: [],
      accessTokens: [],
      listInstallations: [],
      listRepositories: [],
      listWorkflows: [],
      dispatchWorkflow: [],
      listWorkflowRuns: [],
      getWorkflowRun: [],
      getWorkflowRunJobs: [],
      actionsPublicKey: [],
      actionsSecretGet: [],
      actionsSecretPut: [],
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

    const listWorkflowsMatch = pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/actions\/workflows$/,
    )
    if (method === 'GET' && listWorkflowsMatch) {
      const auth = headerValue(request.headers, 'authorization')
      const owner = decodeURIComponent(listWorkflowsMatch[1])
      const repo = decodeURIComponent(listWorkflowsMatch[2])
      state.calls.listWorkflows.push({ owner, repo, auth })
      if (auth !== `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      if (state.listWorkflowsStatus) {
        return jsonResult(state.listWorkflowsStatus, { message: 'Mock failure' })
      }
      return jsonResult(200, {
        total_count: state.workflows.length,
        workflows: state.workflows,
      })
    }

    const dispatchMatch = pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/actions\/workflows\/([^/]+)\/dispatches$/,
    )
    if (method === 'POST' && dispatchMatch) {
      const auth = headerValue(request.headers, 'authorization')
      const owner = decodeURIComponent(dispatchMatch[1])
      const repo = decodeURIComponent(dispatchMatch[2])
      const workflowId = decodeURIComponent(dispatchMatch[3])
      let parsedBody = null
      try {
        parsedBody = JSON.parse(body)
      } catch {
        parsedBody = null
      }
      state.calls.dispatchWorkflow.push({
        owner,
        repo,
        workflowId,
        auth,
        ref: parsedBody?.ref,
        inputs: parsedBody?.inputs,
      })
      if (auth !== `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      if (state.dispatchStatus) {
        return jsonResult(state.dispatchStatus, { message: 'Mock failure' })
      }
      if (!state.workflows.some((workflow) => String(workflow.id) === workflowId)) {
        return jsonResult(404, { message: 'Not Found' })
      }
      const runNumber = 9001 + state.dispatchedRuns.length
      state.dispatchedRuns.push({
        owner,
        repo,
        workflowId,
        ref: parsedBody?.ref,
        id: runNumber,
        createdAt: new Date().toISOString(),
      })
      // GitHub documents 204 No Content for a workflow dispatch.
      return emptyResult(204)
    }

    const workflowRunsMatch = pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/actions\/workflows\/([^/]+)\/runs$/,
    )
    if (method === 'GET' && workflowRunsMatch) {
      const auth = headerValue(request.headers, 'authorization')
      const owner = decodeURIComponent(workflowRunsMatch[1])
      const repo = decodeURIComponent(workflowRunsMatch[2])
      const workflowId = decodeURIComponent(workflowRunsMatch[3])
      state.calls.listWorkflowRuns.push({
        owner,
        repo,
        workflowId,
        auth,
        event: url.searchParams.get('event'),
      })
      if (auth !== `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      if (state.listWorkflowRunsStatus) {
        return jsonResult(state.listWorkflowRunsStatus, { message: 'Mock failure' })
      }
      const runs = state.dispatchedRuns
        .filter(
          (run) =>
            run.owner === owner &&
            run.repo === repo &&
            String(run.workflowId) === workflowId,
        )
        .map((run) => ({
          id: run.id,
          event: 'workflow_dispatch',
          head_branch: run.ref,
          created_at: run.createdAt,
          html_url: `https://github.com/${owner}/${repo}/actions/runs/${run.id}`,
        }))
      return jsonResult(200, { total_count: runs.length, workflow_runs: runs })
    }

    const runMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)$/)
    if (method === 'GET' && runMatch) {
      const auth = headerValue(request.headers, 'authorization')
      const owner = decodeURIComponent(runMatch[1])
      const repo = decodeURIComponent(runMatch[2])
      const runId = decodeURIComponent(runMatch[3])
      state.calls.getWorkflowRun.push({ owner, repo, runId, auth })
      if (auth !== `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      if (state.getWorkflowRunStatus) {
        return jsonResult(state.getWorkflowRunStatus, { message: 'Mock failure' })
      }
      const override = state.workflowRuns[runId]
      const dispatched = state.dispatchedRuns.find((run) => String(run.id) === runId)
      if (!override && !dispatched) return jsonResult(404, { message: 'Not Found' })
      return jsonResult(200, {
        id: Number(runId),
        status: override?.status ?? 'in_progress',
        conclusion: override?.conclusion ?? null,
        html_url: `https://github.com/${owner}/${repo}/actions/runs/${runId}`,
      })
    }

    const runJobsMatch = pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)\/jobs$/,
    )
    if (method === 'GET' && runJobsMatch) {
      const auth = headerValue(request.headers, 'authorization')
      const owner = decodeURIComponent(runJobsMatch[1])
      const repo = decodeURIComponent(runJobsMatch[2])
      const runId = decodeURIComponent(runJobsMatch[3])
      state.calls.getWorkflowRunJobs.push({ owner, repo, runId, auth })
      if (auth !== `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      const jobs = state.workflowRunJobs[runId] ?? []
      return jsonResult(200, { total_count: jobs.length, jobs })
    }

    const publicKeyMatch = pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/actions\/secrets\/public-key$/,
    )
    if (method === 'GET' && publicKeyMatch) {
      const auth = headerValue(request.headers, 'authorization')
      const owner = decodeURIComponent(publicKeyMatch[1])
      const repo = decodeURIComponent(publicKeyMatch[2])
      state.calls.actionsPublicKey.push({ owner, repo, auth })
      if (auth !== `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      const status =
        state.actionsPublicKeyStatusByRepo[`${owner}/${repo}`] ??
        state.actionsPublicKeyStatus
      if (status) return jsonResult(status, { message: 'Mock failure' })
      if (!state.actionsPublicKey) {
        return jsonResult(404, { message: 'Not Found' })
      }
      return jsonResult(200, state.actionsPublicKey)
    }

    const actionsSecretMatch = pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/actions\/secrets\/([A-Z][A-Z0-9_]{0,254})$/,
    )
    if ((method === 'GET' || method === 'PUT') && actionsSecretMatch) {
      const auth = headerValue(request.headers, 'authorization')
      const owner = decodeURIComponent(actionsSecretMatch[1])
      const repo = decodeURIComponent(actionsSecretMatch[2])
      const secretName = actionsSecretMatch[3]
      if (auth !== `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`) {
        return jsonResult(401, { message: 'Bad credentials' })
      }
      const status =
        state.actionsSecretStatusByRepo[`${owner}/${repo}`] ??
        state.actionsSecretStatus
      if (status) return jsonResult(status, { message: 'Mock failure' })
      const key = `${owner}/${repo}/${secretName}`
      if (method === 'GET') {
        state.calls.actionsSecretGet.push({ owner, repo, secretName, auth })
        const saved = state.actionsSecrets[key]
        if (!saved) return jsonResult(404, { message: 'Not Found' })
        return jsonResult(200, {
          name: secretName,
          created_at: saved.created_at,
          updated_at: saved.updated_at,
        })
      }
      let payload = null
      try {
        payload = JSON.parse(body)
      } catch {
        payload = null
      }
      state.calls.actionsSecretPut.push({
        owner,
        repo,
        secretName,
        auth,
        payload,
      })
      if (
        !payload ||
        typeof payload.encrypted_value !== 'string' ||
        !state.actionsPublicKey ||
        payload.key_id !== state.actionsPublicKey.key_id
      ) {
        return jsonResult(422, { message: 'Invalid secret payload' })
      }
      const timestamp = new Date().toISOString()
      state.actionsSecrets[key] = {
        encrypted_value: payload.encrypted_value,
        key_id: payload.key_id,
        created_at: timestamp,
        updated_at: timestamp,
      }
      return jsonResult(201, {})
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
