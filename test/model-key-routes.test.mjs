import assert from 'node:assert/strict'
import test from 'node:test'
import { createGitHubProvider } from '../server/github-provider.mjs'
import {
  GITHUB_MODEL_KEY_SECRET_NAME,
  decodeActionsPublicKey,
  encryptActionsSecret,
  isValidActionsSecretValue,
} from '../server/github-secrets.mjs'
import {
  MOCK_GITHUB_CONFIG,
  MOCK_GITHUB_SECRETS,
  createMockGitHub,
  createTestActionsKeyPair,
  createTestGitHubKeyPair,
} from './github-helpers.mjs'
import { createClient, startTestServer } from './helpers.mjs'

const MODEL_KEY = 'sk-model-key-secret-1234567890'

async function connectGitHub(client, mock) {
  const start = await client.request('/api/github/connect/start', {
    method: 'POST',
  })
  assert.equal(start.status, 200, JSON.stringify(start.body))
  const installUrl = new URL(start.body.installUrl)
  const installState = installUrl.searchParams.get('state')
  assert.ok(installState)
  const install = await client.request('/api/github/connect/install', {
    method: 'POST',
    body: { installationId: '4242', state: installState },
  })
  assert.equal(install.status, 200, JSON.stringify(install.body))
  const authorizeUrl = new URL(install.body.authorizeUrl)
  const oauthState = authorizeUrl.searchParams.get('state')
  assert.ok(oauthState)
  const complete = await client.request('/api/github/connect/complete', {
    method: 'POST',
    body: { code: mock.state.oauthCode, state: oauthState },
  })
  assert.equal(complete.status, 200, JSON.stringify(complete.body))
}

async function addProject(client, overrides) {
  const response = await client.request('/api/projects', {
    method: 'POST',
    body: {
      name: 'Notes app',
      repositoryUrl: 'https://github.com/octocat/hello-world',
      defaultBranch: 'main',
      checksCommand: '',
      ...overrides,
    },
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body.project
}

async function setupModelKey({ connect = false, projects = [] } = {}) {
  const keyPair = createTestGitHubKeyPair('pkcs8')
  const actionsKey = createTestActionsKeyPair()
  const mock = createMockGitHub({
    publicKey: keyPair.publicKey,
    actionsKey,
  })
  const provider = createGitHubProvider(
    {
      ...MOCK_GITHUB_CONFIG,
      privateKey: keyPair.privateKeyPem,
      apiBaseUrl: 'https://api.github.test',
      webBaseUrl: 'https://github.test',
    },
    { fetch: mock.fetchImpl },
  )
  const logs = []
  const server = await startTestServer({
    githubProvider: provider,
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
  const createdProjects = []
  if (connect) {
    await connectGitHub(client, mock)
    mock.state.appInstallations = [mock.state.installation]
  }
  for (const project of projects) {
    createdProjects.push(await addProject(client, project))
  }
  return { server, client, mock, actionsKey, logs, projects: createdProjects }
}

function assertNoSecrets(value, secrets) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of secrets) {
    assert.equal(
      text.includes(secret),
      false,
      `response leaked secret marker: ${secret}`,
    )
  }
}

function knownSecrets(actionsKey) {
  return [
    MODEL_KEY,
    MOCK_GITHUB_CONFIG.clientSecret,
    MOCK_GITHUB_SECRETS.userToken,
    MOCK_GITHUB_SECRETS.installationToken,
    actionsKey.publicKeyBase64,
    'BEGIN RSA PRIVATE KEY',
    'BEGIN PRIVATE KEY',
  ]
}

test('model key routes enforce session, Origin, CSRF, configuration, and connection', async () => {
  const unconfigured = await startTestServer()
  try {
    const anonymous = createClient(unconfigured.baseUrl)
    assert.equal((await anonymous.request('/api/github/model-key')).status, 401)
    assert.equal(
      (
        await anonymous.request('/api/github/model-key', {
          method: 'POST',
          body: { apiKey: MODEL_KEY },
        })
      ).status,
      401,
    )

    const client = createClient(unconfigured.baseUrl)
    assert.equal((await client.login()).status, 200)
    const get = await client.request('/api/github/model-key')
    assert.equal(get.status, 503)
    assert.equal(get.body.error.code, 'github_not_configured')
    const post = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: MODEL_KEY },
    })
    assert.equal(post.status, 503)
    assert.equal(post.body.error.code, 'github_not_configured')
  } finally {
    await unconfigured.close()
  }

  const { server, client } = await setupModelKey()
  try {
    const noCsrf = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: MODEL_KEY },
      csrf: false,
    })
    assert.equal(noCsrf.status, 403)
    assert.equal(noCsrf.body.error.code, 'csrf_failed')

    const badOrigin = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: MODEL_KEY },
      origin: 'https://evil.example',
    })
    assert.equal(badOrigin.status, 403)
    assert.equal(badOrigin.body.error.code, 'origin_rejected')

    const notConnectedGet = await client.request('/api/github/model-key')
    assert.equal(notConnectedGet.status, 409)
    assert.equal(notConnectedGet.body.error.code, 'github_not_connected')
    const notConnectedPost = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: MODEL_KEY },
    })
    assert.equal(notConnectedPost.status, 409)
    assert.equal(notConnectedPost.body.error.code, 'github_not_connected')

    const wrongMethod = await client.request('/api/github/model-key', {
      method: 'DELETE',
    })
    assert.equal(wrongMethod.status, 405)
  } finally {
    await server.close()
  }
})

test('model key route validates strict input without echoing the key', async () => {
  const { server, client, mock, actionsKey, logs } = await setupModelKey({
    connect: true,
    projects: [{ name: 'Notes app' }],
  })
  try {
    const cases = [
      [{}, 'apiKey'],
      [{ apiKey: '' }, 'apiKey'],
      [{ apiKey: 'short' }, 'apiKey'],
      [{ apiKey: 'valid key with spaces' }, 'apiKey'],
      [{ apiKey: 'sk-model\nsecret-key-12345' }, 'apiKey'],
      [{ apiKey: 12345678 }, 'apiKey'],
      [{ apiKey: MODEL_KEY, extra: true }, '_form'],
    ]
    for (const [body, field] of cases) {
      const response = await client.request('/api/github/model-key', {
        method: 'POST',
        body,
      })
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.equal(response.body.error.code, 'validation_failed')
      assert.ok(response.body.error.fields[field])
      assertNoSecrets(response, [MODEL_KEY])
      assertNoSecrets(logs, knownSecrets(actionsKey))
    }
    assert.equal(mock.state.calls.actionsPublicKey.length, 0)
    assert.equal(mock.state.calls.actionsSecretPut.length, 0)

    const invalidJson = await client.request('/api/github/model-key', {
      method: 'POST',
      rawBody: '{bad json',
      headers: { 'Content-Type': 'application/json' },
    })
    assert.equal(invalidJson.status, 400)
    assert.equal(invalidJson.body.error.code, 'invalid_json')
  } finally {
    await server.close()
  }
})

test('model key is sealed for each repository, stored write-only, and never returned', async () => {
  const { server, client, mock, actionsKey, logs, projects } = await setupModelKey({
    connect: true,
    projects: [
      { name: 'Notes app', repositoryUrl: 'https://github.com/octocat/hello-world' },
      {
        name: 'Internal tools',
        repositoryUrl: 'https://github.com/acme-org/internal-tools',
        defaultBranch: 'trunk',
      },
    ],
  })
  try {
    assert.equal(projects.length, 2)
    const initial = await client.request('/api/github/model-key')
    assert.equal(initial.status, 200, JSON.stringify(initial.body))
    assert.equal(initial.body.secretName, GITHUB_MODEL_KEY_SECRET_NAME)
    const initialByUrl = new Map(
      initial.body.projects.map((project) => [project.repositoryUrl, project]),
    )
    assert.deepEqual(
      initialByUrl.get('https://github.com/octocat/hello-world'),
      {
        projectId: projects[0].id,
        projectName: 'Notes app',
        repositoryUrl: 'https://github.com/octocat/hello-world',
        configured: false,
      },
    )
    assert.deepEqual(
      initialByUrl.get('https://github.com/acme-org/internal-tools'),
      {
        projectId: projects[1].id,
        projectName: 'Internal tools',
        repositoryUrl: 'https://github.com/acme-org/internal-tools',
        configured: false,
      },
    )
    assert.equal(mock.state.calls.actionsSecretGet.length, 2)
    for (const call of mock.state.calls.actionsSecretGet) {
      assert.equal(call.auth, `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`)
      assert.equal(call.secretName, GITHUB_MODEL_KEY_SECRET_NAME)
    }
    assertNoSecrets(initial, knownSecrets(actionsKey))

    const save = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: MODEL_KEY },
    })
    assert.equal(save.status, 200, JSON.stringify(save.body))
    assert.equal(save.body.secretName, GITHUB_MODEL_KEY_SECRET_NAME)
    assert.equal(save.body.results.length, 2)
    const resultsByUrl = new Map(
      save.body.results.map((result) => [result.repositoryUrl, result]),
    )
    assert.deepEqual(
      {
        projectId: resultsByUrl.get('https://github.com/octocat/hello-world').projectId,
        projectName: resultsByUrl.get('https://github.com/octocat/hello-world').projectName,
        ok: resultsByUrl.get('https://github.com/octocat/hello-world').ok,
      },
      { projectId: projects[0].id, projectName: 'Notes app', ok: true },
    )
    assert.deepEqual(
      {
        projectId: resultsByUrl.get('https://github.com/acme-org/internal-tools').projectId,
        projectName: resultsByUrl.get('https://github.com/acme-org/internal-tools').projectName,
        ok: resultsByUrl.get('https://github.com/acme-org/internal-tools').ok,
      },
      { projectId: projects[1].id, projectName: 'Internal tools', ok: true },
    )
    assertNoSecrets(save, knownSecrets(actionsKey))
    assert.equal(save.text.includes('sk-model'), false)

    assert.equal(mock.state.calls.actionsPublicKey.length, 2)
    assert.equal(mock.state.calls.actionsSecretPut.length, 2)
    const sealedValues = []
    for (const call of mock.state.calls.actionsSecretPut) {
      assert.equal(call.auth, `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`)
      assert.equal(call.secretName, 'OPEN_AGENT_HUB_MODEL_KEY')
      assert.equal(call.payload.key_id, actionsKey.keyId)
      assert.equal(typeof call.payload.encrypted_value, 'string')
      assert.equal(call.payload.encrypted_value.includes(MODEL_KEY), false)
      assert.equal(
        actionsKey.decrypt(call.payload.encrypted_value),
        MODEL_KEY,
        'GitHub mock must be able to decrypt the sealed value',
      )
      sealedValues.push(call.payload.encrypted_value)
    }
    assert.notEqual(sealedValues[0], sealedValues[1])

    const keys = Object.keys(mock.state.actionsSecrets).sort()
    assert.deepEqual(keys, [
      'acme-org/internal-tools/OPEN_AGENT_HUB_MODEL_KEY',
      'octocat/hello-world/OPEN_AGENT_HUB_MODEL_KEY',
    ])
    for (const saved of Object.values(mock.state.actionsSecrets)) {
      assert.equal(saved.encrypted_value.includes(MODEL_KEY), false)
      assert.equal(saved.key_id, actionsKey.keyId)
    }

    const status = await client.request('/api/github/model-key')
    assert.equal(status.status, 200)
    for (const project of status.body.projects) {
      assert.equal(project.configured, true)
      assert.equal(project.error, undefined)
      assert.equal(typeof project.updatedAt, 'string')
    }
    assertNoSecrets(status, knownSecrets(actionsKey))

    // Rotation seals a fresh ciphertext and still never returns either key.
    const rotation = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: 'sk-rotated-model-key-abcdef' },
    })
    assert.equal(rotation.status, 200)
    assert.ok(rotation.body.results.every((result) => result.ok))
    const rotated = mock.state.calls.actionsSecretPut.at(-1)
    assert.equal(
      actionsKey.decrypt(rotated.payload.encrypted_value),
      'sk-rotated-model-key-abcdef',
    )
    assert.equal(
      rotated.payload.encrypted_value.includes('sk-rotated-model-key-abcdef'),
      false,
    )
    assertNoSecrets(logs, knownSecrets(actionsKey))
  } finally {
    await server.close()
  }
})

test('model key route reports per-project failures and permission errors clearly', async () => {
  const { server, client, mock, actionsKey, logs, projects } = await setupModelKey({
    connect: true,
    projects: [
      { name: 'Notes app', repositoryUrl: 'https://github.com/octocat/hello-world' },
      {
        name: 'Internal tools',
        repositoryUrl: 'https://github.com/acme-org/internal-tools',
        defaultBranch: 'trunk',
      },
    ],
  })
  try {
    mock.state.actionsSecretStatusByRepo['acme-org/internal-tools'] = 403
    const save = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: MODEL_KEY },
    })
    assert.equal(save.status, 200, JSON.stringify(save.body))
    assert.equal(save.body.results.length, 2)
    const savedByUrl = new Map(
      save.body.results.map((result) => [result.repositoryUrl, result]),
    )
    assert.equal(savedByUrl.get('https://github.com/octocat/hello-world').ok, true)
    assert.equal(savedByUrl.get('https://github.com/octocat/hello-world').projectId, projects[0].id)
    const deniedResult = savedByUrl.get('https://github.com/acme-org/internal-tools')
    assert.equal(deniedResult.ok, false)
    assert.equal(deniedResult.projectId, projects[1].id)
    assert.equal(deniedResult.error.code, 'github_secrets_permission_denied')
    assert.match(deniedResult.error.message, /Secrets read and write/i)
    assertNoSecrets(save, knownSecrets(actionsKey))

    const status = await client.request('/api/github/model-key')
    assert.equal(status.status, 200)
    const statusByUrl = new Map(
      status.body.projects.map((project) => [project.repositoryUrl, project]),
    )
    assert.equal(statusByUrl.get('https://github.com/octocat/hello-world').configured, true)
    assert.equal(statusByUrl.get('https://github.com/acme-org/internal-tools').configured, false)
    assert.equal(
      statusByUrl.get('https://github.com/acme-org/internal-tools').error.code,
      'github_secrets_permission_denied',
    )
    assert.match(
      statusByUrl.get('https://github.com/acme-org/internal-tools').error.message,
      /GitHub App cannot manage Actions secrets/,
    )
    assertNoSecrets(status, knownSecrets(actionsKey))

    // A 403 on the public-key lookup is also a clear per-project permission error.
    mock.state.actionsSecretStatusByRepo['acme-org/internal-tools'] = null
    mock.state.actionsPublicKeyStatusByRepo['acme-org/internal-tools'] = 403
    const publicKeyDenied = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: MODEL_KEY },
    })
    assert.equal(publicKeyDenied.status, 200)
    const publicKeyByUrl = new Map(
      publicKeyDenied.body.results.map((result) => [result.repositoryUrl, result]),
    )
    assert.equal(publicKeyByUrl.get('https://github.com/octocat/hello-world').ok, true)
    assert.equal(publicKeyByUrl.get('https://github.com/acme-org/internal-tools').ok, false)
    assert.equal(
      publicKeyByUrl.get('https://github.com/acme-org/internal-tools').error.code,
      'github_secrets_permission_denied',
    )

    // Unexpected upstream failures map to a generic safe error without leaking bodies.
    mock.state.actionsPublicKeyStatusByRepo['acme-org/internal-tools'] = 500
    const upstream = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: MODEL_KEY },
    })
    assert.equal(upstream.status, 200)
    const upstreamByUrl = new Map(
      upstream.body.results.map((result) => [result.repositoryUrl, result]),
    )
    assert.equal(upstreamByUrl.get('https://github.com/acme-org/internal-tools').ok, false)
    assert.equal(
      upstreamByUrl.get('https://github.com/acme-org/internal-tools').error.code,
      'github_unavailable',
    )
    assert.equal(
      upstreamByUrl
        .get('https://github.com/acme-org/internal-tools')
        .error.message.includes('Mock failure'),
      false,
    )
    assertNoSecrets(logs, knownSecrets(actionsKey))
  } finally {
    await server.close()
  }
})

test('model key route returns an empty result set when no projects are registered', async () => {
  const { server, client, mock } = await setupModelKey({ connect: true })
  try {
    const status = await client.request('/api/github/model-key')
    assert.equal(status.status, 200)
    assert.deepEqual(status.body, {
      secretName: GITHUB_MODEL_KEY_SECRET_NAME,
      projects: [],
    })
    const save = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { apiKey: MODEL_KEY },
    })
    assert.equal(save.status, 200)
    assert.deepEqual(save.body, {
      secretName: GITHUB_MODEL_KEY_SECRET_NAME,
      results: [],
    })
    assert.equal(mock.state.calls.actionsPublicKey.length, 0)
    assert.equal(mock.state.calls.actionsSecretPut.length, 0)
  } finally {
    await server.close()
  }
})

test('sealed-box helper encrypts round-trip with fresh randomness and rejects bad inputs', () => {
  const actionsKey = createTestActionsKeyPair()
  const first = encryptActionsSecret(MODEL_KEY, actionsKey.publicKeyBase64)
  const second = encryptActionsSecret(MODEL_KEY, actionsKey.publicKeyBase64)
  assert.notEqual(first, second)
  assert.equal(actionsKey.decrypt(first), MODEL_KEY)
  assert.equal(actionsKey.decrypt(second), MODEL_KEY)
  assert.notEqual(decodeActionsPublicKey(actionsKey.publicKeyBase64), null)
  assert.equal(decodeActionsPublicKey('not-a-key'), null)
  assert.equal(decodeActionsPublicKey(''), null)
  assert.equal(isValidActionsSecretValue(MODEL_KEY), true)
  assert.equal(isValidActionsSecretValue('short'), true)
  assert.equal(isValidActionsSecretValue(''), false)
  assert.equal(isValidActionsSecretValue('has space'), false)
  assert.equal(isValidActionsSecretValue('line\nbreak'), false)
  assert.equal(isValidActionsSecretValue('x'.repeat(4097)), false)
  assert.throws(() => encryptActionsSecret(MODEL_KEY, 'not-a-key'))
  assert.throws(() => encryptActionsSecret('bad key', actionsKey.publicKeyBase64))
})
