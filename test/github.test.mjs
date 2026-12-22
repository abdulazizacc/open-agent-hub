import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { createGitHubProvider } from '../server/github-provider.mjs'
import {
  MOCK_GITHUB_CONFIG,
  MOCK_GITHUB_REPOSITORIES,
  MOCK_GITHUB_SECRETS,
  createMockGitHub,
  createTestGitHubKeyPair,
} from './github-helpers.mjs'
import { VALID_PROJECT, createClient, startTestServer } from './helpers.mjs'

test('repository token requests are limited to the exact target and write permissions', async () => {
  const keys = createTestGitHubKeyPair('pkcs8')
  const mock = createMockGitHub({ publicKey: keys.publicKey })
  mock.state.appInstallations = [mock.state.installation]
  const tokenRequests = []
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url)
    if (url.pathname === '/repos/octocat/private-notes') {
      return new Response(JSON.stringify({ id: 102, full_name: 'octocat/private-notes' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }
    if (url.pathname === '/app/installations/4242/access_tokens' && init.body) {
      const request = JSON.parse(init.body)
      if (!request.repository_ids) return mock.fetchImpl(input, init)
      tokenRequests.push(request)
      return new Response(JSON.stringify({
        token: 'scoped-token', repositories: [{ id: 102 }],
        expires_at: '2026-12-23T00:00:00Z',
      }), { status: 201, headers: { 'content-type': 'application/json' } })
    }
    return mock.fetchImpl(input, init)
  }
  const provider = createGitHubProvider({ ...MOCK_GITHUB_CONFIG,
    privateKey: keys.privateKeyPem, apiBaseUrl: 'https://api.github.test',
  }, { fetch: fetchImpl })
  const result = await provider.createRepositoryToken({ owner: 'octocat', repo: 'private-notes' })
  assert.equal(result.token, 'scoped-token')
  assert.equal(result.repository, 'octocat/private-notes')
  assert.deepEqual(tokenRequests, [{ repository_ids: [102], permissions: {
    contents: 'write', pull_requests: 'write',
  } }])
})

async function setupGitHub({ now, keyFormat = 'pkcs1' } = {}) {
  const keyPair = createTestGitHubKeyPair(keyFormat)
  const mock = createMockGitHub({ publicKey: keyPair.publicKey })
  const provider = createGitHubProvider(
    {
      ...MOCK_GITHUB_CONFIG,
      privateKey: keyPair.privateKeyPem,
      apiBaseUrl: 'https://api.github.test',
      webBaseUrl: 'https://github.test',
    },
    { fetch: mock.fetchImpl, now },
  )
  const logs = []
  const server = await startTestServer({
    githubProvider: provider,
    now,
    logger: {
      error(...args) {
        logs.push(
          args
            .map((arg) =>
              typeof arg === 'string'
                ? arg
                : arg instanceof Error
                  ? arg.message
                  : String(arg),
            )
            .join(' '),
        )
      },
    },
  })
  const client = createClient(server.baseUrl)
  const login = await client.login()
  assert.equal(login.status, 200)
  return {
    server,
    client,
    mock,
    logs,
    keyPair,
    provider,
  }
}

function stateFromInstallUrl(response) {
  assert.equal(response.status, 200)
  assert.equal(typeof response.body.installUrl, 'string')
  const url = new URL(response.body.installUrl)
  assert.equal(url.origin, 'https://github.test')
  assert.equal(
    url.pathname,
    `/apps/${MOCK_GITHUB_CONFIG.slug}/installations/new`,
  )
  const state = url.searchParams.get('state')
  assert.ok(state && state.length >= 32)
  return { url, state }
}

async function beginInstall(client) {
  const response = await client.request('/api/github/connect/start', {
    method: 'POST',
  })
  return stateFromInstallUrl(response)
}

async function beginOAuth(client, installState, installationId = '4242') {
  const response = await client.request('/api/github/connect/install', {
    method: 'POST',
    body: { installationId, state: installState },
  })
  assert.equal(response.status, 200)
  const authorizeUrl = new URL(response.body.authorizeUrl)
  assert.equal(authorizeUrl.origin, 'https://github.test')
  assert.equal(authorizeUrl.pathname, '/login/oauth/authorize')
  return {
    authorizeUrl,
    state: authorizeUrl.searchParams.get('state'),
    challenge: authorizeUrl.searchParams.get('code_challenge'),
  }
}

async function connectGitHub(client, mock) {
  const install = await beginInstall(client)
  const oauth = await beginOAuth(client, install.state)
  const complete = await client.request('/api/github/connect/complete', {
    method: 'POST',
    body: { code: mock.state.oauthCode, state: oauth.state },
  })
  assert.equal(complete.status, 200)
  return { install, oauth, complete }
}

function assertNoKnownSecrets(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of [
    MOCK_GITHUB_CONFIG.clientSecret,
    MOCK_GITHUB_SECRETS.userToken,
    MOCK_GITHUB_SECRETS.installationToken,
    'BEGIN RSA PRIVATE KEY',
    'BEGIN PRIVATE KEY',
  ]) {
    assert.equal(
      text.includes(secret),
      false,
      `response/database/logs leaked credential marker: ${secret}`,
    )
  }
}

test('GitHub endpoints report unconfigured state and keep unauthenticated access blocked', async () => {
  const server = await startTestServer()
  try {
    const anonymous = createClient(server.baseUrl)
    assert.equal((await anonymous.request('/api/github/status')).status, 401)
    assert.equal(
      (
        await anonymous.request('/api/github/connect/start', {
          method: 'POST',
        })
      ).status,
      401,
    )
    assert.equal((await anonymous.request('/api/github/repositories')).status, 401)

    const client = createClient(server.baseUrl)
    assert.equal((await client.login()).status, 200)
    const status = await client.request('/api/github/status')
    assert.equal(status.status, 200)
    assert.deepEqual(status.body, { configured: false, connected: false })

    const start = await client.request('/api/github/connect/start', {
      method: 'POST',
    })
    assert.equal(start.status, 503)
    assert.equal(start.body.error.code, 'github_not_configured')

    const repositories = await client.request('/api/github/repositories')
    assert.equal(repositories.status, 503)
    assert.equal(repositories.body.error.code, 'github_not_configured')

    const project = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
    })
    assert.equal(project.status, 201)
  } finally {
    await server.close()
  }
})

test('GitHub mutations enforce session, Origin, and CSRF checks', async () => {
  const { server, mock, client } = await setupGitHub()
  try {
    const anonymous = createClient(server.baseUrl)
    const unauthStart = await anonymous.request('/api/github/connect/start', {
      method: 'POST',
    })
    assert.equal(unauthStart.status, 401)

    const noCsrf = await client.request('/api/github/connect/start', {
      method: 'POST',
      csrf: false,
    })
    assert.equal(noCsrf.status, 403)
    assert.equal(noCsrf.body.error.code, 'csrf_failed')

    const badOrigin = await client.request('/api/github/connect/start', {
      method: 'POST',
      origin: 'https://evil.example',
    })
    assert.equal(badOrigin.status, 403)
    assert.equal(badOrigin.body.error.code, 'origin_rejected')

    await connectGitHub(client, mock)
    const badRefreshOrigin = await client.request('/api/github/disconnect', {
      method: 'POST',
      origin: 'https://evil.example',
    })
    assert.equal(badRefreshOrigin.status, 403)
    assert.equal(badRefreshOrigin.body.error.code, 'origin_rejected')

    const noCsrfDisconnect = await client.request('/api/github/disconnect', {
      method: 'POST',
      csrf: false,
    })
    assert.equal(noCsrfDisconnect.status, 403)
    assert.equal(noCsrfDisconnect.body.error.code, 'csrf_failed')

    const noCsrfAdd = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [101] },
      csrf: false,
    })
    assert.equal(noCsrfAdd.status, 403)
    assert.equal(noCsrfAdd.body.error.code, 'csrf_failed')
  } finally {
    await server.close()
  }
})

test('GitHub App connect flow verifies installation with PKCE and stores no credentials', async () => {
  const { server, client, mock, logs } = await setupGitHub()
  try {
    const statusBefore = await client.request('/api/github/status')
    assert.equal(statusBefore.status, 200)
    assert.deepEqual(statusBefore.body, { configured: true, connected: false })

    const install = await beginInstall(client)
    assertNoKnownSecrets(install.url.toString())

    const storedInstallStates = server.app.db
      .prepare('SELECT * FROM github_oauth_states')
      .all()
    assert.equal(storedInstallStates.length, 1)
    assert.equal(storedInstallStates[0].purpose, 'install')
    assert.notEqual(storedInstallStates[0].state_hash, install.state)
    assert.equal(
      storedInstallStates[0].state_hash,
      createHash('sha256').update(install.state).digest('hex'),
    )
    assert.equal(storedInstallStates[0].code_verifier, null)

    const wrongState = await client.request('/api/github/connect/install', {
      method: 'POST',
      body: { installationId: '4242', state: 'not-the-right-state' },
    })
    assert.equal(wrongState.status, 400)
    assert.equal(wrongState.body.error.code, 'invalid_oauth_state')

    const oauth = await beginOAuth(client, install.state)
    const redirectUri = oauth.authorizeUrl.searchParams.get('redirect_uri')
    assert.equal(redirectUri, `${server.baseUrl}/github/callback`)
    assert.equal(
      oauth.authorizeUrl.searchParams.get('client_id'),
      MOCK_GITHUB_CONFIG.clientId,
    )
    assert.equal(oauth.authorizeUrl.searchParams.get('code_challenge_method'), 'S256')
    assert.ok(oauth.challenge && oauth.challenge.length >= 32)
    assert.ok(oauth.state && oauth.state !== install.state && oauth.state.length >= 32)
    assert.equal(oauth.authorizeUrl.searchParams.get('scope'), null)
    assert.equal(oauth.authorizeUrl.searchParams.get('client_secret'), null)
    assertNoKnownSecrets(oauth.authorizeUrl.toString())

    const replayInstall = await client.request('/api/github/connect/install', {
      method: 'POST',
      body: { installationId: '4242', state: install.state },
    })
    assert.equal(replayInstall.status, 400)
    assert.equal(replayInstall.body.error.code, 'invalid_oauth_state')

    const storedOAuthStates = server.app.db
      .prepare('SELECT * FROM github_oauth_states')
      .all()
    assert.equal(storedOAuthStates.length, 1)
    assert.equal(storedOAuthStates[0].purpose, 'oauth')
    assert.equal(storedOAuthStates[0].installation_id, '4242')
    assert.ok(storedOAuthStates[0].code_verifier)

    const badState = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: { code: mock.state.oauthCode, state: 'wrong-oauth-state' },
    })
    assert.equal(badState.status, 400)
    assert.equal(badState.body.error.code, 'invalid_oauth_state')

    const complete = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: { code: mock.state.oauthCode, state: oauth.state },
    })
    assert.equal(complete.status, 200)
    assert.equal(complete.body.connection.accountLogin, 'octocat')
    assert.equal(complete.body.connection.accountType, 'User')
    assert.ok(!Number.isNaN(Date.parse(complete.body.connection.connectedAt)))
    assert.equal('installationId' in complete.body.connection, false)
    assertNoKnownSecrets(complete.body)

    assert.equal(mock.state.calls.tokenExchange.length, 1)
    const exchange = mock.state.calls.tokenExchange[0]
    assert.equal(exchange.clientId, MOCK_GITHUB_CONFIG.clientId)
    assert.equal(exchange.clientSecret, MOCK_GITHUB_CONFIG.clientSecret)
    assert.equal(exchange.code, mock.state.oauthCode)
    assert.equal(exchange.redirectUri, `${server.baseUrl}/github/callback`)
    assert.equal(
      createHash('sha256').update(exchange.codeVerifier).digest('base64url'),
      oauth.challenge,
    )

    assert.equal(mock.state.calls.userInstallations.length, 1)
    assert.equal(
      mock.state.calls.userInstallations[0].auth,
      `Bearer ${MOCK_GITHUB_SECRETS.userToken}`,
    )
    assert.equal(mock.state.calls.revocations.length, 1)
    assert.equal(
      mock.state.calls.revocations[0].revokedToken,
      MOCK_GITHUB_SECRETS.userToken,
    )

    const statusAfter = await client.request('/api/github/status')
    assert.equal(statusAfter.status, 200)
    assert.equal(statusAfter.body.configured, true)
    assert.equal(statusAfter.body.connected, true)
    assert.deepEqual(statusAfter.body.connection, complete.body.connection)

    const connectionColumns = server.app.db
      .prepare('PRAGMA table_info(github_connections)')
      .all()
      .map((column) => column.name)
    assert.deepEqual(connectionColumns, [
      'id',
      'installation_id',
      'account_login',
      'account_type',
      'connected_at',
    ])
    const connectionRows = server.app.db
      .prepare('SELECT * FROM github_connections')
      .all()
    assert.equal(connectionRows.length, 1)
    assert.equal(connectionRows[0].installation_id, '4242')
    assert.equal(
      server.app.db.prepare('SELECT * FROM github_oauth_states').all().length,
      0,
    )
    const stateRows = JSON.stringify(
      server.app.db.prepare('SELECT * FROM github_oauth_states').all(),
    )
    assertNoKnownSecrets(stateRows)
    assertNoKnownSecrets(JSON.stringify(connectionRows))
    assertNoKnownSecrets(logs.join('\n'))

    const replayComplete = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: { code: mock.state.oauthCode, state: oauth.state },
    })
    assert.equal(replayComplete.status, 400)
    assert.equal(replayComplete.body.error.code, 'invalid_oauth_state')
    assert.equal(mock.state.calls.tokenExchange.length, 1)
  } finally {
    await server.close()
  }
})

test('GitHub connect resumes with OAuth when exactly one active installation exists', async () => {
  const { server, client, mock, logs } = await setupGitHub()
  try {
    mock.state.appInstallations = [mock.state.installation]

    const start = await client.request('/api/github/connect/start', {
      method: 'POST',
    })
    assert.equal(start.status, 200)
    assert.equal('installUrl' in start.body, false)
    assert.equal(typeof start.body.authorizeUrl, 'string')
    assertNoKnownSecrets(start.body)

    const authorizeUrl = new URL(start.body.authorizeUrl)
    assert.equal(authorizeUrl.origin, 'https://github.test')
    assert.equal(authorizeUrl.pathname, '/login/oauth/authorize')
    assert.equal(
      authorizeUrl.searchParams.get('client_id'),
      MOCK_GITHUB_CONFIG.clientId,
    )
    assert.equal(
      authorizeUrl.searchParams.get('redirect_uri'),
      `${server.baseUrl}/github/callback`,
    )
    assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(authorizeUrl.searchParams.get('scope'), null)
    assert.equal(authorizeUrl.searchParams.get('client_secret'), null)
    const oauthState = authorizeUrl.searchParams.get('state')
    const challenge = authorizeUrl.searchParams.get('code_challenge')
    assert.ok(oauthState && oauthState.length >= 32)
    assert.ok(challenge && challenge.length >= 32)
    assertNoKnownSecrets(authorizeUrl.toString())

    assert.equal(mock.state.calls.listInstallations.length, 1)
    const listed = mock.state.calls.listInstallations[0]
    assert.equal(listed.decoded.header.alg, 'RS256')
    assert.equal(listed.decoded.payload.iss, MOCK_GITHUB_CONFIG.appId)
    assert.equal(JSON.stringify(start.body).includes(mock.state.lastJwt), false)

    const storedStates = server.app.db
      .prepare('SELECT * FROM github_oauth_states')
      .all()
    assert.equal(storedStates.length, 1)
    assert.equal(storedStates[0].purpose, 'oauth')
    assert.equal(storedStates[0].installation_id, '4242')
    assert.notEqual(storedStates[0].state_hash, oauthState)
    assert.equal(
      storedStates[0].state_hash,
      createHash('sha256').update(oauthState).digest('hex'),
    )
    assert.ok(storedStates[0].code_verifier)
    assertNoKnownSecrets(JSON.stringify(storedStates))

    const complete = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: { code: mock.state.oauthCode, state: oauthState },
    })
    assert.equal(complete.status, 200)
    assert.equal(complete.body.connection.accountLogin, 'octocat')
    assert.equal(complete.body.connection.accountType, 'User')
    assertNoKnownSecrets(complete.body)

    assert.equal(mock.state.calls.tokenExchange.length, 1)
    const exchange = mock.state.calls.tokenExchange[0]
    assert.equal(
      createHash('sha256').update(exchange.codeVerifier).digest('base64url'),
      challenge,
    )
    assert.equal(mock.state.calls.userInstallations.length, 1)
    assert.equal(
      mock.state.calls.userInstallations[0].auth,
      `Bearer ${MOCK_GITHUB_SECRETS.userToken}`,
    )
    assert.equal(mock.state.calls.revocations.length, 1)
    assert.equal(
      mock.state.calls.revocations[0].revokedToken,
      MOCK_GITHUB_SECRETS.userToken,
    )

    const connectionRows = server.app.db
      .prepare('SELECT * FROM github_connections')
      .all()
    assert.equal(connectionRows.length, 1)
    assert.equal(connectionRows[0].installation_id, '4242')
    assert.equal(
      server.app.db.prepare('SELECT * FROM github_oauth_states').all().length,
      0,
    )
    assertNoKnownSecrets(JSON.stringify(connectionRows))
    assertNoKnownSecrets(logs.join('\n'))

    const status = await client.request('/api/github/status')
    assert.equal(status.body.connected, true)
    assert.equal(status.body.connection.accountLogin, 'octocat')
  } finally {
    await server.close()
  }
})

test('GitHub connect falls back to install flow with multiple, suspended, or unlistable installations', async () => {
  const multiple = await setupGitHub()
  try {
    multiple.mock.state.appInstallations = [
      multiple.mock.state.installation,
      {
        id: 4243,
        account: { login: 'acme-org', type: 'Organization' },
      },
    ]
    const start = await multiple.client.request('/api/github/connect/start', {
      method: 'POST',
    })
    const { url, state } = stateFromInstallUrl(start)
    assert.equal(start.body.authorizeUrl, undefined)
    assert.equal(
      multiple.server.app.db.prepare('SELECT * FROM github_oauth_states').all()[0]
        .purpose,
      'install',
    )
    assertNoKnownSecrets(url.toString())
    assert.ok(state)
    assertNoKnownSecrets(multiple.logs.join('\n'))
  } finally {
    await multiple.server.close()
  }

  const suspended = await setupGitHub()
  try {
    suspended.mock.state.appInstallations = [
      {
        ...suspended.mock.state.installation,
        suspended_at: '2024-01-01T00:00:00Z',
      },
    ]
    const start = await suspended.client.request('/api/github/connect/start', {
      method: 'POST',
    })
    stateFromInstallUrl(start)
    assert.equal(start.body.authorizeUrl, undefined)
    assertNoKnownSecrets(suspended.logs.join('\n'))
  } finally {
    await suspended.server.close()
  }

  const listingFailure = await setupGitHub()
  try {
    listingFailure.mock.state.listInstallationsStatus = 500
    const start = await listingFailure.client.request('/api/github/connect/start', {
      method: 'POST',
    })
    stateFromInstallUrl(start)
    assert.equal(start.body.authorizeUrl, undefined)
    assert.equal(listingFailure.mock.state.calls.listInstallations.length, 1)
    assertNoKnownSecrets(start.body)
    assertNoKnownSecrets(listingFailure.logs.join('\n'))
  } finally {
    await listingFailure.server.close()
  }
})

test('GitHub connection rejects failed OAuth exchanges and spoofed installations', async () => {
  const failedExchange = await setupGitHub()
  try {
    failedExchange.mock.state.oauthFail = true
    const install = await beginInstall(failedExchange.client)
    const oauth = await beginOAuth(failedExchange.client, install.state)
    const complete = await failedExchange.client.request(
      '/api/github/connect/complete',
      {
        method: 'POST',
        body: { code: 'rejected-code', state: oauth.state },
      },
    )
    assert.equal(complete.status, 400)
    assert.equal(complete.body.error.code, 'github_authorization_failed')
    assert.equal(failedExchange.mock.state.calls.revocations.length, 0)
    assert.equal(
      (
        await failedExchange.client.request('/api/github/status')
      ).body.connected,
      false,
    )
    assertNoKnownSecrets(complete.body)
    assertNoKnownSecrets(failedExchange.logs.join('\n'))
  } finally {
    await failedExchange.server.close()
  }

  const spoofedInstallation = await setupGitHub()
  try {
    spoofedInstallation.mock.state.installations = [
      { id: 9999, account: { login: 'someone-else', type: 'User' } },
    ]
    const install = await beginInstall(spoofedInstallation.client)
    const oauth = await beginOAuth(spoofedInstallation.client, install.state, '4242')
    const complete = await spoofedInstallation.client.request(
      '/api/github/connect/complete',
      {
        method: 'POST',
        body: { code: spoofedInstallation.mock.state.oauthCode, state: oauth.state },
      },
    )
    assert.equal(complete.status, 403)
    assert.equal(complete.body.error.code, 'github_installation_not_authorized')
    assert.equal(spoofedInstallation.mock.state.calls.revocations.length, 1)
    assert.equal(
      (
        await spoofedInstallation.client.request('/api/github/status')
      ).body.connected,
      false,
    )
    assert.equal(
      spoofedInstallation.server.app.db
        .prepare('SELECT * FROM github_connections')
        .all().length,
      0,
    )
    assertNoKnownSecrets(complete.body)
    assertNoKnownSecrets(spoofedInstallation.logs.join('\n'))
  } finally {
    await spoofedInstallation.server.close()
  }
})

test('GitHub OAuth state expires and is bound to the initiating session', async () => {
  let currentTime = 1_700_000_000_000
  const now = () => currentTime
  const { server, client, mock } = await setupGitHub({ now })
  try {
    const install = await beginInstall(client)
    currentTime += 11 * 60 * 1000
    const expiredInstall = await client.request('/api/github/connect/install', {
      method: 'POST',
      body: { installationId: '4242', state: install.state },
    })
    assert.equal(expiredInstall.status, 400)
    assert.equal(expiredInstall.body.error.code, 'invalid_oauth_state')

    const secondInstall = await beginInstall(client)
    const otherClient = createClient(server.baseUrl)
    assert.equal((await otherClient.login()).status, 200)
    const crossSession = await otherClient.request('/api/github/connect/install', {
      method: 'POST',
      body: { installationId: '4242', state: secondInstall.state },
    })
    assert.equal(crossSession.status, 400)
    assert.equal(crossSession.body.error.code, 'invalid_oauth_state')

    const thirdInstall = await beginInstall(client)
    const oauth = await beginOAuth(client, thirdInstall.state)
    currentTime += 11 * 60 * 1000
    const expiredComplete = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: { code: mock.state.oauthCode, state: oauth.state },
    })
    assert.equal(expiredComplete.status, 400)
    assert.equal(expiredComplete.body.error.code, 'invalid_oauth_state')
    assert.equal(mock.state.calls.tokenExchange.length, 0)
  } finally {
    await server.close()
  }
})

test('GitHub repositories list server-validated metadata and only selected repositories become projects', async () => {
  const { server, client, mock, logs } = await setupGitHub()
  try {
    await connectGitHub(client, mock)

    const manual = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
    })
    assert.equal(manual.status, 201)

    const listed = await client.request('/api/github/repositories')
    assert.equal(listed.status, 200)
    assert.equal(mock.state.calls.accessTokens.length, 1)
    assert.equal(mock.state.calls.accessTokens[0].installationId, '4242')
    assert.equal(mock.state.calls.accessTokens[0].decoded.header.alg, 'RS256')
    assert.equal(mock.state.calls.accessTokens[0].decoded.payload.iss, MOCK_GITHUB_CONFIG.appId)
    const jwtPayload = mock.state.calls.accessTokens[0].decoded.payload
    assert.ok(jwtPayload.exp > jwtPayload.iat)
    assert.ok(jwtPayload.exp - jwtPayload.iat <= 600)
    assert.equal(mock.state.calls.listRepositories.length, 1)
    assert.equal(
      mock.state.calls.listRepositories[0].auth,
      `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`,
    )
    assertNoKnownSecrets(listed.body)
    assert.equal(JSON.stringify(listed.body).includes(mock.state.lastJwt), false)

    const noSecretsInDb = JSON.stringify(
      server.app.db.prepare('SELECT * FROM github_connections').all(),
    )
    assertNoKnownSecrets(noSecretsInDb)

    assert.deepEqual(
      listed.body.repositories.map((repository) => ({
        id: repository.id,
        name: repository.name,
        owner: repository.owner,
        fullName: repository.fullName,
        htmlUrl: repository.htmlUrl,
        visibility: repository.visibility,
        defaultBranch: repository.defaultBranch,
        registered: repository.registered,
      })),
      MOCK_GITHUB_REPOSITORIES.map((repository) => ({
        id: repository.id,
        name: repository.name,
        owner: repository.owner.login,
        fullName: repository.full_name,
        htmlUrl: `https://github.com/${repository.full_name}`,
        visibility: repository.visibility,
        defaultBranch: repository.default_branch,
        registered: false,
      })),
    )

    const injected = await client.request('/api/github/projects', {
      method: 'POST',
      body: {
        repositoryIds: [102],
        repositoryUrl: 'https://github.com/attacker/evil',
        name: 'Injected name',
        defaultBranch: 'evil',
      },
    })
    assert.equal(injected.status, 422)
    assert.equal(injected.body.error.code, 'validation_failed')
    assert.equal(
      (
        await client.request('/api/projects')
      ).body.projects.length,
      1,
    )

    const duplicateIds = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [102, 102] },
    })
    assert.equal(duplicateIds.status, 422)
    assert.equal(duplicateIds.body.error.fields.repositoryIds, 'Choose each repository only once.')

    const emptySelection = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [] },
    })
    assert.equal(emptySelection.status, 422)

    const unavailable = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [999] },
    })
    assert.equal(unavailable.status, 422)
    assert.equal(unavailable.body.error.code, 'github_repository_unavailable')

    const selected = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [102] },
    })
    assert.equal(selected.status, 201)
    assert.equal(selected.body.projects.length, 1)
    const added = selected.body.projects[0]
    assert.equal(added.name, 'private-notes')
    assert.equal(added.repositoryUrl, 'https://github.com/octocat/private-notes')
    assert.equal(added.defaultBranch, 'develop')
    assert.equal(added.checksCommand, '')
    assert.match(added.id, /^prj_/)

    const listedAfter = await client.request('/api/github/repositories')
    assert.equal(listedAfter.status, 200)
    assert.deepEqual(
      listedAfter.body.repositories.map((repository) => ({
        id: repository.id,
        registered: repository.registered,
        projectId: repository.projectId,
      })),
      [
        { id: 101, registered: false, projectId: undefined },
        { id: 102, registered: true, projectId: added.id },
        { id: 103, registered: false, projectId: undefined },
      ],
    )

    const duplicate = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [102] },
    })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.error.code, 'project_already_registered')

    const mixed = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [101, 102] },
    })
    assert.equal(mixed.status, 409)
    assert.equal(mixed.body.error.code, 'project_already_registered')
    const projectsAfterMixed = await client.request('/api/projects')
    assert.equal(projectsAfterMixed.body.projects.length, 2)

    const multi = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [101, 103] },
    })
    assert.equal(multi.status, 201)
    assert.deepEqual(
      multi.body.projects.map((project) => ({
        name: project.name,
        repositoryUrl: project.repositoryUrl,
        defaultBranch: project.defaultBranch,
      })),
      [
        {
          name: 'hello-world',
          repositoryUrl: 'https://github.com/octocat/hello-world',
          defaultBranch: 'main',
        },
        {
          name: 'internal-tools',
          repositoryUrl: 'https://github.com/acme-org/internal-tools',
          defaultBranch: 'trunk',
        },
      ],
    )

    const manualDuplicate = await client.request('/api/projects', {
      method: 'POST',
      body: { ...VALID_PROJECT },
    })
    assert.equal(manualDuplicate.status, 422)

    const pendingInstall = await beginInstall(client)
    const disconnected = await client.request('/api/github/disconnect', {
      method: 'POST',
    })
    assert.equal(disconnected.status, 200)
    assert.deepEqual(disconnected.body, { ok: true, connected: false })

    const statusAfter = await client.request('/api/github/status')
    assert.deepEqual(statusAfter.body, { configured: true, connected: false })

    const listAfterDisconnect = await client.request('/api/github/repositories')
    assert.equal(listAfterDisconnect.status, 409)
    assert.equal(listAfterDisconnect.body.error.code, 'github_not_connected')

    const addAfterDisconnect = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [101] },
    })
    assert.equal(addAfterDisconnect.status, 409)
    assert.equal(addAfterDisconnect.body.error.code, 'github_not_connected')

    const staleInstall = await client.request('/api/github/connect/install', {
      method: 'POST',
      body: { installationId: '4242', state: pendingInstall.state },
    })
    assert.equal(staleInstall.status, 400)
    assert.equal(staleInstall.body.error.code, 'invalid_oauth_state')

    const projectsAfterDisconnect = await client.request('/api/projects')
    assert.equal(projectsAfterDisconnect.body.projects.length, 4)
    assertNoKnownSecrets(logs.join('\n'))
  } finally {
    await server.close()
  }
})

test('GitHub provider accepts PKCS#8 keys and paginates repository listings', async () => {
  const keyPair = createTestGitHubKeyPair('pkcs8')
  const mock = createMockGitHub({ publicKey: keyPair.publicKey })
  mock.state.repositories = Array.from({ length: 150 }, (_, index) => ({
    ...MOCK_GITHUB_REPOSITORIES[0],
    id: 1000 + index,
    name: `repo-${1000 + index}`,
  }))
  const provider = createGitHubProvider(
    {
      ...MOCK_GITHUB_CONFIG,
      privateKey: keyPair.privateKeyPem,
      apiBaseUrl: 'https://api.github.test',
      webBaseUrl: 'https://github.test',
    },
    { fetch: mock.fetchImpl },
  )
  const repositories = await provider.listRepositories({ installationId: '4242' })
  assert.equal(repositories.length, 150)
  assert.deepEqual(
    mock.state.calls.listRepositories.map((call) => call.page),
    [1, 2],
  )
  assert.equal(mock.state.calls.listRepositories[0].perPage, 100)
  assert.equal(repositories[0].fullName, 'octocat/repo-1000')
  assert.equal(repositories[149].fullName, 'octocat/repo-1149')
})

test('GitHub repository listing handles empty, unavailable, and malformed upstream responses safely', async () => {
  const { server, client, mock, logs } = await setupGitHub()
  try {
    await connectGitHub(client, mock)

    mock.state.repositories = []
    const empty = await client.request('/api/github/repositories')
    assert.equal(empty.status, 200)
    assert.deepEqual(empty.body, { repositories: [] })

    mock.state.repositories = MOCK_GITHUB_REPOSITORIES.map((repository) => ({
      ...repository,
    }))
    mock.state.listRepositoriesStatus = 500
    const upstreamFailure = await client.request('/api/github/repositories')
    assert.equal(upstreamFailure.status, 502)
    assert.equal(upstreamFailure.body.error.code, 'github_unavailable')
    mock.state.listRepositoriesStatus = null

    mock.state.accessTokenStatus = 404
    const unavailableInstallation = await client.request('/api/github/repositories')
    assert.equal(unavailableInstallation.status, 409)
    assert.equal(
      unavailableInstallation.body.error.code,
      'github_installation_unavailable',
    )
    mock.state.accessTokenStatus = null

    mock.state.repositories = [
      { ...MOCK_GITHUB_REPOSITORIES[0], id: 'not-a-number' },
    ]
    const invalidData = await client.request('/api/github/repositories')
    assert.equal(invalidData.status, 502)
    assert.equal(invalidData.body.error.code, 'github_unavailable')
    assert.equal(logs.some((line) => line.includes('invalid_github_response')), true)

    assertNoKnownSecrets(upstreamFailure.body)
    assertNoKnownSecrets(unavailableInstallation.body)
    assertNoKnownSecrets(invalidData.body)
    assertNoKnownSecrets(logs.join('\n'))
  } finally {
    await server.close()
  }
})

test('GitHub provider treats a 204 dispatch as success and resolves the run URL', async () => {
  const { server, mock, provider } = await setupGitHub()
  try {
    mock.state.appInstallations = [mock.state.installation]
    const params = {
      owner: 'octocat',
      repo: 'private-notes',
      workflowId: '42',
      ref: 'develop',
      inputs: {
        task_id: 'tsk_1',
        run_id: 'run_1',
        branch: 'agent/branch',
        prompt: 'Add a feature',
        checks_command: '',
      },
    }

    const dispatch = await provider.dispatchWorkflow(params)
    assert.equal(dispatch.id, '9001')
    assert.equal(
      dispatch.htmlUrl,
      'https://github.com/octocat/private-notes/actions/runs/9001',
    )
    assert.equal(mock.state.calls.dispatchWorkflow.length, 1)
    assert.ok(mock.state.calls.listWorkflowRuns.length >= 1)
    assert.equal(mock.state.calls.listWorkflowRuns[0].event, 'workflow_dispatch')

    mock.state.dispatchStatus = 403
    await assert.rejects(provider.dispatchWorkflow(params), (error) => {
      assert.equal(error.code, 'github_actions_forbidden')
      assert.match(error.message, /Actions read and write/)
      return true
    })

    mock.state.dispatchStatus = 404
    await assert.rejects(provider.dispatchWorkflow(params), (error) => {
      assert.equal(error.code, 'github_actions_workflow_missing')
      return true
    })
  } finally {
    await server.close()
  }
})

test('GitHub provider reads workflow run state and failed steps', async () => {
  const { server, mock, provider } = await setupGitHub()
  try {
    mock.state.appInstallations = [mock.state.installation]
    mock.state.workflowRuns['9001'] = { status: 'completed', conclusion: 'failure' }
    mock.state.workflowRunJobs['9001'] = [
      {
        id: 1,
        steps: [
          { name: 'Checkout repository default branch', conclusion: 'success' },
          { name: 'Run agent', conclusion: 'failure' },
        ],
      },
    ]

    const run = await provider.getWorkflowRun({
      owner: 'octocat',
      repo: 'private-notes',
      runId: '9001',
    })
    assert.equal(run.status, 'completed')
    assert.equal(run.conclusion, 'failure')
    assert.equal(run.started, true)
    assert.deepEqual(run.failedSteps, ['Run agent'])
    assert.equal(run.htmlUrl, 'https://github.com/octocat/private-notes/actions/runs/9001')

    mock.state.workflowRuns['9002'] = { status: 'completed', conclusion: 'failure' }
    mock.state.workflowRunJobs['9002'] = [{ id: 2, steps: [] }]
    const notStarted = await provider.getWorkflowRun({
      owner: 'octocat',
      repo: 'private-notes',
      runId: '9002',
    })
    assert.equal(notStarted.started, false)
    assert.deepEqual(notStarted.failedSteps, [])

    await assert.rejects(
      provider.getWorkflowRun({ owner: 'octocat', repo: 'private-notes', runId: '9999' }),
      (error) => {
        assert.equal(error.code, 'github_run_not_found')
        return true
      },
    )
  } finally {
    await server.close()
  }
})
