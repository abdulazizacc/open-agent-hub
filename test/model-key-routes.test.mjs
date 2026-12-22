import assert from 'node:assert/strict'
import test from 'node:test'
import { createGitHubProvider } from '../server/github-provider.mjs'
import {
  decodeActionsPublicKey,
  encryptActionsSecret,
  isValidActionsSecretValue,
} from '../server/github-secrets.mjs'
import { listModelProviders } from '../server/model-providers.mjs'
import {
  MOCK_GITHUB_CONFIG,
  MOCK_GITHUB_SECRETS,
  createMockGitHub,
  createTestActionsKeyPair,
  createTestGitHubKeyPair,
} from './github-helpers.mjs'
import { createClient, startTestServer } from './helpers.mjs'

const OPENCODE_KEY = 'oc_sk_test_opencode_secret_key_1234567890'
const OPENROUTER_KEY = 'sk-or-v1-test-openrouter-secret-key-1234567890'
const ROTATED_OPENROUTER_KEY = 'sk-or-v1-rotated-openrouter-key-abcdef0123456789'
const GEMINI_KEY = 'AIzaTestGeminiSecretKey1234567890'
const OPENROUTER_MODEL = 'openrouter/deepseek/deepseek-v4.1-flash'
const GEMINI_MODEL = 'google/gemini-3.8-flash'
const MODEL_CONFIG_SECRET_NAME = 'OPEN_AGENT_HUB_MODEL_CONFIG'
const OPENCODE_SECRET_NAME = 'OPEN_AGENT_HUB_OPENCODE_API_KEY'
const OPENROUTER_SECRET_NAME = 'OPEN_AGENT_HUB_OPENROUTER_API_KEY'
const GEMINI_SECRET_NAME = 'OPEN_AGENT_HUB_GEMINI_API_KEY'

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
    OPENROUTER_KEY,
    ROTATED_OPENROUTER_KEY,
    GEMINI_KEY,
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
          body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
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
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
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
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
      csrf: false,
    })
    assert.equal(noCsrf.status, 403)
    assert.equal(noCsrf.body.error.code, 'csrf_failed')

    const badOrigin = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
      origin: 'https://evil.example',
    })
    assert.equal(badOrigin.status, 403)
    assert.equal(badOrigin.body.error.code, 'origin_rejected')

    const notConnectedGet = await client.request('/api/github/model-key')
    assert.equal(notConnectedGet.status, 409)
    assert.equal(notConnectedGet.body.error.code, 'github_not_connected')
    const notConnectedPost = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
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

test('model key route validates strict provider engine input without echoing the key', async () => {
  const { server, client, mock, actionsKey, logs } = await setupModelKey({
    connect: true,
    projects: [{ name: 'Notes app' }],
  })
  try {
    const cases = [
      [{}, 'provider'],
      [{ apiKey: 'short' }, ['provider', 'apiKey']],
      [
        { provider: 'opencode', model: 'opencode/deepseek-v4.1-flash', apiKey: OPENROUTER_KEY },
        'apiKey',
      ],
      [
        { provider: 'opencode', model: 'opencode/deepseek-v4.1-flash', apiKey: GEMINI_KEY },
        'apiKey',
      ],
      [{ provider: 'openai', model: 'openai/gpt-5-mini', apiKey: OPENROUTER_KEY }, 'provider'],
      [{ provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: '' }, 'apiKey'],
      [{ provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: 'short' }, 'apiKey'],
      [
        {
          provider: 'openrouter',
          model: OPENROUTER_MODEL,
          apiKey: 'valid key with spaces',
        },
        'apiKey',
      ],
      [
        {
          provider: 'openrouter',
          model: OPENROUTER_MODEL,
          apiKey: 'sk-or-v1\nsecret-key-12345',
        },
        'apiKey',
      ],
      [{ provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: 12345678 }, 'apiKey'],
      [
        { provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash', apiKey: OPENROUTER_KEY },
        'model',
      ],
      [
        { provider: 'openrouter', model: 'opencode/deepseek-v4.1-flash', apiKey: OPENROUTER_KEY },
        'model',
      ],
      [{ provider: 'gemini', model: OPENROUTER_MODEL, apiKey: GEMINI_KEY }, 'model'],
      [{ provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: GEMINI_KEY }, 'apiKey'],
      [{ provider: 'gemini', model: GEMINI_MODEL, apiKey: OPENROUTER_KEY }, 'apiKey'],
      [
        { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY, extra: true },
        '_form',
      ],
    ]
    for (const [body, expectedFields] of cases) {
      const fields = Array.isArray(expectedFields) ? expectedFields : [expectedFields]
      const response = await client.request('/api/github/model-key', {
        method: 'POST',
        body,
      })
      assert.equal(response.status, 422, JSON.stringify({ body, response: response.body }))
      assert.equal(response.body.error.code, 'validation_failed', JSON.stringify(body))
      for (const field of fields) {
        assert.ok(response.body.error.fields[field], `${JSON.stringify(body)} -> ${field}`)
      }
      assertNoSecrets(response, [OPENROUTER_KEY, GEMINI_KEY, ...knownSecrets(actionsKey)])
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

test('provider key is sealed for each repository, stored write-only, and never returned', async () => {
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
    const expectedProviders = listModelProviders()
    assert.deepEqual(
      expectedProviders.map((provider) => provider.id),
      ['opencode', 'openrouter', 'gemini'],
    )

    const initial = await client.request('/api/github/model-key')
    assert.equal(initial.status, 200, JSON.stringify(initial.body))
    assert.equal(initial.body.modelSecretName, MODEL_CONFIG_SECRET_NAME)
    assert.equal(initial.body.current, null)
    assert.deepEqual(initial.body.providers, expectedProviders)
    const initialByUrl = new Map(
      initial.body.projects.map((project) => [project.repositoryUrl, project]),
    )
    assert.deepEqual(initialByUrl.get('https://github.com/octocat/hello-world'), {
      projectId: projects[0].id,
      projectName: 'Notes app',
      repositoryUrl: 'https://github.com/octocat/hello-world',
      providers: expectedProviders.map((provider) => ({ ...provider, configured: false })),
    })
    assert.deepEqual(initialByUrl.get('https://github.com/acme-org/internal-tools'), {
      projectId: projects[1].id,
      projectName: 'Internal tools',
      repositoryUrl: 'https://github.com/acme-org/internal-tools',
      providers: expectedProviders.map((provider) => ({ ...provider, configured: false })),
    })
    assert.equal(mock.state.calls.actionsSecretGet.length, 6)
    for (const call of mock.state.calls.actionsSecretGet) {
      assert.equal(call.auth, `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`)
      assert.ok(
        [OPENCODE_SECRET_NAME, OPENROUTER_SECRET_NAME, GEMINI_SECRET_NAME].includes(
          call.secretName,
        ),
      )
    }
    assertNoSecrets(initial, knownSecrets(actionsKey))

    const save = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
    })
    assert.equal(save.status, 200, JSON.stringify(save.body))
    assert.equal(save.body.provider, 'openrouter')
    assert.equal(save.body.label, 'OpenRouter')
    assert.equal(save.body.secretName, OPENROUTER_SECRET_NAME)
    assert.equal(save.body.modelSecretName, MODEL_CONFIG_SECRET_NAME)
    assert.equal(save.body.model, OPENROUTER_MODEL)
    assert.equal(save.body.keySavedRequested, true)
    assert.equal(typeof save.body.config.updatedAt, 'string')
    assert.deepEqual(
      { ...save.body.config, updatedAt: undefined },
      { provider: 'openrouter', model: OPENROUTER_MODEL, updatedAt: undefined },
    )
    assert.equal(save.body.results.length, 2)
    const resultsByUrl = new Map(
      save.body.results.map((result) => [result.repositoryUrl, result]),
    )
    assert.deepEqual(
      {
        projectId: resultsByUrl.get('https://github.com/octocat/hello-world').projectId,
        projectName: resultsByUrl.get('https://github.com/octocat/hello-world').projectName,
        provider: resultsByUrl.get('https://github.com/octocat/hello-world').provider,
        model: resultsByUrl.get('https://github.com/octocat/hello-world').model,
        keySaved: resultsByUrl.get('https://github.com/octocat/hello-world').keySaved,
        ok: resultsByUrl.get('https://github.com/octocat/hello-world').ok,
      },
      {
        projectId: projects[0].id,
        projectName: 'Notes app',
        provider: 'openrouter',
        model: OPENROUTER_MODEL,
        keySaved: true,
        ok: true,
      },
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

    // Each project gets its provider key and the active model config secret.
    assert.equal(mock.state.calls.actionsPublicKey.length, 4)
    assert.equal(mock.state.calls.actionsSecretPut.length, 4)
    const putsBySecret = new Map()
    for (const call of mock.state.calls.actionsSecretPut) {
      assert.equal(call.auth, `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`)
      assert.equal(call.payload.key_id, actionsKey.keyId)
      assert.equal(typeof call.payload.encrypted_value, 'string')
      const key = `${call.owner}/${call.repo}/${call.secretName}`
      putsBySecret.set(key, [...(putsBySecret.get(key) ?? []), call])
    }
    for (const repo of ['octocat/hello-world', 'acme-org/internal-tools']) {
      const providerPuts = putsBySecret.get(`${repo}/${OPENROUTER_SECRET_NAME}`)
      assert.equal(providerPuts.length, 1)
      assert.equal(
        providerPuts[0].payload.encrypted_value.includes(OPENROUTER_KEY),
        false,
      )
      assert.equal(
        actionsKey.decrypt(providerPuts[0].payload.encrypted_value),
        OPENROUTER_KEY,
        'GitHub mock must be able to decrypt the sealed provider key',
      )
      const configPuts = putsBySecret.get(`${repo}/${MODEL_CONFIG_SECRET_NAME}`)
      assert.equal(configPuts.length, 1)
      assert.equal(
        actionsKey.decrypt(configPuts[0].payload.encrypted_value),
        OPENROUTER_MODEL,
      )
    }
    const sealedKeyValues = mock.state.calls.actionsSecretPut
      .filter((call) => call.secretName === OPENROUTER_SECRET_NAME)
      .map((call) => call.payload.encrypted_value)
    assert.notEqual(sealedKeyValues[0], sealedKeyValues[1])

    const keys = Object.keys(mock.state.actionsSecrets).sort()
    assert.deepEqual(keys, [
      `acme-org/internal-tools/${MODEL_CONFIG_SECRET_NAME}`,
      `acme-org/internal-tools/${OPENROUTER_SECRET_NAME}`,
      `octocat/hello-world/${MODEL_CONFIG_SECRET_NAME}`,
      `octocat/hello-world/${OPENROUTER_SECRET_NAME}`,
    ])
    for (const saved of Object.values(mock.state.actionsSecrets)) {
      assert.equal(saved.encrypted_value.includes(OPENROUTER_KEY), false)
      assert.equal(saved.key_id, actionsKey.keyId)
    }

    const status = await client.request('/api/github/model-key')
    assert.equal(status.status, 200)
    assert.deepEqual(status.body.current, save.body.config)
    for (const project of status.body.projects) {
      const opencode = project.providers.find((provider) => provider.id === 'opencode')
      const openrouter = project.providers.find((provider) => provider.id === 'openrouter')
      const gemini = project.providers.find((provider) => provider.id === 'gemini')
      assert.equal(opencode.configured, false)
      assert.equal(openrouter.configured, true)
      assert.equal(typeof openrouter.updatedAt, 'string')
      assert.equal(openrouter.error, undefined)
      assert.equal(gemini.configured, false)
      assert.equal(gemini.updatedAt, undefined)
    }
    assertNoSecrets(status, knownSecrets(actionsKey))

    // Rotation seals a fresh ciphertext and still never returns either key.
    const rotation = await client.request('/api/github/model-key', {
      method: 'POST',
      body: {
        provider: 'openrouter',
        model: OPENROUTER_MODEL,
        apiKey: ROTATED_OPENROUTER_KEY,
      },
    })
    assert.equal(rotation.status, 200)
    assert.ok(rotation.body.results.every((result) => result.ok))
    const rotated = mock.state.calls.actionsSecretPut
      .filter((call) => call.secretName === OPENROUTER_SECRET_NAME)
      .at(-1)
    assert.equal(
      actionsKey.decrypt(rotated.payload.encrypted_value),
      ROTATED_OPENROUTER_KEY,
    )
    assert.equal(
      rotated.payload.encrypted_value.includes(ROTATED_OPENROUTER_KEY),
      false,
    )
    assertNoSecrets(logs, knownSecrets(actionsKey))
  } finally {
    await server.close()
  }
})

test('provider engine switches models using saved keys and reports missing keys', async () => {
  const { server, client, mock, actionsKey, logs } = await setupModelKey({
    connect: true,
    projects: [{ name: 'Notes app', repositoryUrl: 'https://github.com/octocat/hello-world' }],
  })
  try {
    // No provider key saved yet: switching without a key must fail safely.
    const missing = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { provider: 'gemini', model: GEMINI_MODEL },
    })
    assert.equal(missing.status, 200, JSON.stringify(missing.body))
    assert.equal(missing.body.keySavedRequested, false)
    assert.equal(missing.body.config, null)
    assert.equal(missing.body.results.length, 1)
    assert.equal(missing.body.results[0].ok, false)
    assert.equal(missing.body.results[0].keySaved, false)
    assert.equal(missing.body.results[0].error.code, 'model_key_missing')
    assert.match(missing.body.results[0].error.message, /No Google Gemini API key/)
    assert.equal(mock.state.calls.actionsSecretPut.length, 0)

    const first = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
    })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.equal(first.body.results[0].ok, true)
    assert.equal(first.body.results[0].keySaved, true)
    assert.equal(first.body.config.provider, 'openrouter')
    assert.equal(first.body.config.model, OPENROUTER_MODEL)
    assert.equal(mock.state.calls.actionsSecretPut.length, 2)

    // The provider is inferred from the key prefix when omitted; a gemini/
    // model id is normalized to the google/ provider prefix.
    const gemini = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { model: 'gemini/gemini-3.8-flash', apiKey: GEMINI_KEY },
    })
    assert.equal(gemini.status, 200, JSON.stringify(gemini.body))
    assert.equal(gemini.body.provider, 'gemini')
    assert.equal(gemini.body.label, 'Google Gemini')
    assert.equal(gemini.body.secretName, GEMINI_SECRET_NAME)
    assert.equal(gemini.body.model, GEMINI_MODEL)
    assert.equal(gemini.body.results[0].ok, true)
    assert.equal(gemini.body.results[0].keySaved, true)
    assert.equal(gemini.body.config.provider, 'gemini')
    assert.equal(gemini.body.config.model, GEMINI_MODEL)
    assert.equal(mock.state.calls.actionsSecretPut.length, 4)
    const geminiKeyPut = mock.state.calls.actionsSecretPut.find(
      (call) => call.secretName === GEMINI_SECRET_NAME,
    )
    assert.equal(actionsKey.decrypt(geminiKeyPut.payload.encrypted_value), GEMINI_KEY)
    const geminiConfigPut = mock.state.calls.actionsSecretPut.filter(
      (call) => call.secretName === MODEL_CONFIG_SECRET_NAME,
    ).at(-1)
    assert.equal(
      actionsKey.decrypt(geminiConfigPut.payload.encrypted_value),
      GEMINI_MODEL,
    )

    // Switch back to OpenRouter with its saved key: no key needs to be re-sent.
    const switched = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL },
    })
    assert.equal(switched.status, 200, JSON.stringify(switched.body))
    assert.equal(switched.body.keySavedRequested, false)
    assert.equal(switched.body.results[0].ok, true)
    assert.equal(switched.body.results[0].keySaved, false)
    assert.equal(switched.body.config.provider, 'openrouter')
    assert.equal(switched.body.config.model, OPENROUTER_MODEL)
    // Only the model config secret is written; the saved provider key is reused.
    assert.equal(mock.state.calls.actionsSecretPut.length, 5)
    const switchedPut = mock.state.calls.actionsSecretPut.at(-1)
    assert.equal(switchedPut.secretName, MODEL_CONFIG_SECRET_NAME)
    assert.equal(
      actionsKey.decrypt(switchedPut.payload.encrypted_value),
      OPENROUTER_MODEL,
    )

    const status = await client.request('/api/github/model-key')
    assert.equal(status.status, 200)
    assert.equal(status.body.current.provider, 'openrouter')
    assert.equal(status.body.current.model, OPENROUTER_MODEL)
    const providers = status.body.projects[0].providers
    assert.equal(providers.find((provider) => provider.id === 'openrouter').configured, true)
    assert.equal(providers.find((provider) => provider.id === 'gemini').configured, true)
    assertNoSecrets(status, knownSecrets(actionsKey))
    assertNoSecrets([missing, first, gemini, switched], knownSecrets(actionsKey))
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
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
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
    assert.equal(save.body.config.provider, 'openrouter')
    assertNoSecrets(save, knownSecrets(actionsKey))

    const status = await client.request('/api/github/model-key')
    assert.equal(status.status, 200)
    const statusByUrl = new Map(
      status.body.projects.map((project) => [project.repositoryUrl, project]),
    )
    const healthy = statusByUrl.get('https://github.com/octocat/hello-world')
    assert.equal(
      healthy.providers.find((provider) => provider.id === 'openrouter').configured,
      true,
    )
    assert.equal(
      healthy.providers.find((provider) => provider.id === 'gemini').configured,
      false,
    )
    const denied = statusByUrl.get('https://github.com/acme-org/internal-tools')
    assert.equal(denied.configured, undefined)
    assert.equal(denied.error, undefined)
    for (const provider of denied.providers) {
      assert.equal(provider.configured, false)
      assert.equal(provider.error.code, 'github_secrets_permission_denied')
      assert.match(
        provider.error.message,
        /GitHub App cannot manage Actions secrets/,
      )
    }
    assertNoSecrets(status, knownSecrets(actionsKey))

    // A 403 on the public-key lookup is also a clear per-project permission error.
    mock.state.actionsSecretStatusByRepo['acme-org/internal-tools'] = null
    mock.state.actionsPublicKeyStatusByRepo['acme-org/internal-tools'] = 403
    const publicKeyDenied = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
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
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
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
      modelSecretName: MODEL_CONFIG_SECRET_NAME,
      providers: listModelProviders(),
      current: null,
      projects: [],
    })
    const save = await client.request('/api/github/model-key', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
    })
    assert.equal(save.status, 200)
    assert.deepEqual(save.body, {
      provider: 'openrouter',
      label: 'OpenRouter',
      secretName: OPENROUTER_SECRET_NAME,
      modelSecretName: MODEL_CONFIG_SECRET_NAME,
      model: OPENROUTER_MODEL,
      keySavedRequested: true,
      results: [],
      config: null,
    })
    assert.equal(mock.state.calls.actionsPublicKey.length, 0)
    assert.equal(mock.state.calls.actionsSecretPut.length, 0)
  } finally {
    await server.close()
  }
})

test('sealed-box helper encrypts round-trip with fresh randomness and rejects bad inputs', () => {
  const actionsKey = createTestActionsKeyPair()
  const first = encryptActionsSecret(OPENROUTER_KEY, actionsKey.publicKeyBase64)
  const second = encryptActionsSecret(OPENROUTER_KEY, actionsKey.publicKeyBase64)
  assert.notEqual(first, second)
  assert.equal(actionsKey.decrypt(first), OPENROUTER_KEY)
  assert.equal(actionsKey.decrypt(second), OPENROUTER_KEY)
  assert.notEqual(decodeActionsPublicKey(actionsKey.publicKeyBase64), null)
  assert.equal(decodeActionsPublicKey('not-a-key'), null)
  assert.equal(decodeActionsPublicKey(''), null)
  assert.equal(isValidActionsSecretValue(OPENROUTER_KEY), true)
  assert.equal(isValidActionsSecretValue('short'), true)
  assert.equal(isValidActionsSecretValue(''), false)
  assert.equal(isValidActionsSecretValue('has space'), false)
  assert.equal(isValidActionsSecretValue('line\nbreak'), false)
  assert.equal(isValidActionsSecretValue('x'.repeat(4097)), false)
  assert.throws(() => encryptActionsSecret(OPENROUTER_KEY, 'not-a-key'))
  assert.throws(() => encryptActionsSecret('bad key', actionsKey.publicKeyBase64))
})
