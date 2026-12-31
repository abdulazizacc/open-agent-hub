import assert from 'node:assert/strict'
import { readdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createGitHubProvider } from '../server/github-provider.mjs'
import {
  listModelProviders,
  normalizeModelForProvider,
} from '../server/model-providers.mjs'
import {
  MAX_DISCOVERED_MODEL_IMPORTS,
  planCatalogReconciliation,
} from '../server/model-pool.mjs'
import {
  getAgentRouting,
  getModelCredential,
  getModelHealth,
  listAgentModels,
  listModelCredentials,
  listModelHealth,
  openDatabase,
  saveModelHealth,
  setAgentRouting,
} from '../server/db.mjs'
import {
  MOCK_GITHUB_CONFIG,
  MOCK_GITHUB_SECRETS,
  createMockGitHub,
  createTestActionsKeyPair,
  createTestGitHubKeyPair,
} from './github-helpers.mjs'
import { createClient, startTestServer } from './helpers.mjs'

const OPENCODE_KEY = 'oc_sk_pool_opencode_secret_key_1234567890'
const OPENCODE_SECRET_NAME = 'OPEN_AGENT_HUB_OPENCODE_API_KEY'
const OPENCODE_MODEL = 'opencode/deepseek-v4.1-flash-free'
const OPENROUTER_KEY = 'sk-or-v1-pool-openrouter-secret-key-1234567890'
const OPENROUTER_KEY_2 = 'sk-or-v1-pool-openrouter-secret-key-2-abcdef123456'
const OPENROUTER_KEY_3 = 'sk-or-v1-pool-openrouter-secret-key-3-fedcba654321'
const OPENROUTER_ROTATED = 'sk-or-v1-pool-openrouter-rotated-key-9876543210'
const GEMINI_KEY = 'AIzaPoolGeminiSecretKey1234567890'
const NVIDIA_KEY = 'nvapi-pool-nvidia-secret-key-1234567890'
const OPENROUTER_MODEL = 'openrouter/deepseek/deepseek-v4.1-flash'
const OPENROUTER_MODEL_2 = 'openrouter/anthropic/claude-test-model'
const GEMINI_MODEL = 'google/gemini-3.8-flash'
const PROJECT = {
  name: 'Notes app',
  repositoryUrl: 'https://github.com/octocat/hello-world',
  defaultBranch: 'main',
  checksCommand: '',
}

async function connectGitHub(client, mock) {
  const start = await client.request('/api/github/connect/start', { method: 'POST' })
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

async function setupPoolServer({
  connect = true,
  project = true,
  modelFetch = null,
  projects = null,
} = {}) {
  const keyPair = createTestGitHubKeyPair('pkcs8')
  const actionsKey = createTestActionsKeyPair()
  const mock = createMockGitHub({ publicKey: keyPair.publicKey, actionsKey })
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
    modelFetch: modelFetch ?? (async () => mockProviderResponse(200, { data: [] })),
    logger: {
      error(...args) {
        logs.push(
          args
            .map((arg) => (typeof arg === 'string' ? arg : String(arg)))
            .join(' '),
        )
      },
    },
  })
  const client = createClient(server.baseUrl)
  assert.equal((await client.login()).status, 200)
  if (connect) {
    await connectGitHub(client, mock)
    mock.state.appInstallations = [mock.state.installation]
  }
  const createdProjects = []
  for (const entry of projects ?? (project ? [PROJECT] : [])) {
    const response = await client.request('/api/projects', {
      method: 'POST',
      body: entry,
    })
    assert.equal(response.status, 201, JSON.stringify(response.body))
    createdProjects.push(response.body.project)
  }
  return { server, client, mock, actionsKey, logs, projects: createdProjects }
}

async function saveCredential(client, body) {
  return client.request('/api/github/model-pool/credentials', {
    method: 'POST',
    body,
  })
}

async function addModel(client, body) {
  return client.request('/api/github/model-pool/models', {
    method: 'POST',
    body,
  })
}

function assertNoSecrets(value, secrets) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false, `response leaked secret marker: ${secret}`)
  }
}

function mockProviderResponse(status, payload) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => payload,
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
  }
}

test('saving a key imports the live catalog, retires missing models, and restores them on return', async () => {
  let catalog = [
    { id: 'acme/coder:free', name: 'Acme Coder', pricing: { prompt: '0', completion: '0' } },
    { id: 'acme/paid', name: 'Acme Paid', pricing: { prompt: '0.01', completion: '0.01' } },
  ]
  const modelFetch = async () =>
    mockProviderResponse(200, {
      data: catalog,
    })
  const { server, client } = await setupPoolServer({ modelFetch })
  try {
    const saved = await saveCredential(client, { provider: 'openrouter', apiKey: OPENROUTER_KEY })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.discoveredCount, 1)
    assert.equal(saved.body.staleCount, 0)
    assert.equal(saved.body.restoredCount, 0)
    let status = await client.request('/api/github/model-pool')
    assert.deepEqual(
      status.body.models.map((entry) => entry.modelId),
      ['openrouter/acme/coder:free'],
    )
    const freeModel = status.body.models[0]
    assert.deepEqual(freeModel.tags, ['coding'])
    const disabled = await client.request(`/api/github/model-pool/models/${freeModel.id}`, {
      method: 'PATCH',
      body: { enabled: false },
    })
    assert.equal(disabled.status, 200)
    const rotated = await saveCredential(client, {
      provider: 'openrouter',
      slot: 1,
      apiKey: OPENROUTER_KEY_2,
    })
    assert.equal(rotated.body.discoveredCount, 0)
    status = await client.request('/api/github/model-pool')
    assert.equal(
      status.body.models.find((entry) => entry.id === freeModel.id).enabled,
      false,
    )

    // A model missing from the next successful catalog fetch is retired from
    // routing without deleting the user's configuration, then restored when
    // the provider lists it again.
    catalog = [
      { id: 'acme/paid', name: 'Acme Paid', pricing: { prompt: '0.01', completion: '0.01' } },
    ]
    const retired = await saveCredential(client, {
      provider: 'openrouter',
      slot: 1,
      apiKey: OPENROUTER_KEY_3,
    })
    assert.equal(retired.status, 200)
    assert.equal(retired.body.staleCount, 1)
    assert.equal(retired.body.restoredCount, 0)
    status = await client.request('/api/github/model-pool')
    const stale = status.body.models.find((entry) => entry.id === freeModel.id)
    assert.equal(stale.validationStatus, 'invalid')
    assert.match(stale.validationMessage, /current model catalog/)

    catalog = [
      { id: 'acme/coder:free', name: 'Acme Coder', pricing: { prompt: '0', completion: '0' } },
      { id: 'acme/paid', name: 'Acme Paid', pricing: { prompt: '0.01', completion: '0.01' } },
    ]
    const restored = await saveCredential(client, {
      provider: 'openrouter',
      slot: 1,
      apiKey: OPENROUTER_ROTATED,
    })
    assert.equal(restored.status, 200)
    assert.equal(restored.body.staleCount, 0)
    assert.equal(restored.body.restoredCount, 1)
    status = await client.request('/api/github/model-pool')
    const back = status.body.models.find((entry) => entry.id === freeModel.id)
    assert.equal(back.validationStatus, 'unknown')
    assert.equal(back.enabled, false)
  } finally {
    await server.close()
  }
})

test('saving Gemini and NVIDIA keys imports their live catalog models without pricing checks', async () => {
  const modelFetch = async (url) => {
    const target = String(url)
    if (target.includes('generativelanguage.googleapis.com')) {
      return mockProviderResponse(200, {
        models: [
          { name: 'models/gemini-live', displayName: 'Gemini Live' },
          { name: 'models/gemini-live-pro', displayName: 'Gemini Live Pro' },
        ],
      })
    }
    if (target.includes('integrate.api.nvidia.com')) {
      return mockProviderResponse(200, {
        data: [
          { id: 'meta/llama-live', name: 'Llama Live' },
          { id: 'mistralai/mistral-live', name: 'Mistral Live' },
        ],
      })
    }
    return mockProviderResponse(404, { error: 'not found' })
  }
  const { server, client } = await setupPoolServer({ modelFetch })
  try {
    const gemini = await saveCredential(client, { provider: 'gemini', apiKey: GEMINI_KEY })
    assert.equal(gemini.status, 200, JSON.stringify(gemini.body))
    assert.equal(gemini.body.discoveredCount, 2)

    const nvidia = await saveCredential(client, { provider: 'nvidia', apiKey: NVIDIA_KEY })
    assert.equal(nvidia.status, 200, JSON.stringify(nvidia.body))
    assert.equal(nvidia.body.discoveredCount, 2)

    const status = await client.request('/api/github/model-pool')
    const modelIds = status.body.models.map((entry) => entry.modelId)
    assert.ok(modelIds.includes('google/gemini-live'))
    assert.ok(modelIds.includes('google/gemini-live-pro'))
    assert.ok(modelIds.includes('nvidia/meta/llama-live'))
    assert.ok(modelIds.includes('nvidia/mistralai/mistral-live'))
  } finally {
    await server.close()
  }
})

test('saving a key records credential validation from the live catalog and stays unknown on temporary failures', async () => {
  let nextResponse = mockProviderResponse(401, { error: 'invalid api key' })
  const modelFetch = async () => nextResponse
  const { server, client } = await setupPoolServer({ modelFetch })
  try {
    const rejected = await saveCredential(client, {
      provider: 'openrouter',
      apiKey: OPENROUTER_KEY,
    })
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body))
    assert.equal(rejected.body.credential.validationStatus, 'invalid')
    assert.match(rejected.body.credential.validationMessage, /rejected the API key/)
    assert.equal(rejected.body.discoveredCount, 0)

    nextResponse = mockProviderResponse(503, { error: 'unavailable' })
    const temporary = await saveCredential(client, {
      provider: 'openrouter',
      slot: 1,
      apiKey: OPENROUTER_KEY_2,
    })
    assert.equal(temporary.status, 200, JSON.stringify(temporary.body))
    assert.equal(temporary.body.credential.validationStatus, 'unknown')
    assert.equal(temporary.body.credential.validationMessage, undefined)
    assert.equal(temporary.body.discoveredCount, 0)
  } finally {
    await server.close()
  }
})

test('model pool routes require a session, CSRF, GitHub configuration, and connection', async () => {
  const unconfigured = await startTestServer()
  try {
    const anonymous = createClient(unconfigured.baseUrl)
    assert.equal((await anonymous.request('/api/github/model-pool')).status, 401)
    assert.equal(
      (
        await anonymous.request('/api/github/model-pool/credentials', {
          method: 'POST',
          body: { provider: 'openrouter', apiKey: OPENROUTER_KEY },
        })
      ).status,
      401,
    )

    const client = createClient(unconfigured.baseUrl)
    assert.equal((await client.login()).status, 200)
    const get = await client.request('/api/github/model-pool')
    assert.equal(get.status, 503)
    assert.equal(get.body.error.code, 'github_not_configured')
    const post = await saveCredential(client, {
      provider: 'openrouter',
      apiKey: OPENROUTER_KEY,
    })
    assert.equal(post.status, 503)
    assert.equal(post.body.error.code, 'github_not_configured')
  } finally {
    await unconfigured.close()
  }

  const { server, client } = await setupPoolServer({ connect: false, project: false })
  try {
    const notConnected = await client.request('/api/github/model-pool')
    assert.equal(notConnected.status, 409)
    assert.equal(notConnected.body.error.code, 'github_not_connected')

    const noCsrf = await client.request('/api/github/model-pool/credentials', {
      method: 'POST',
      body: { provider: 'openrouter', apiKey: OPENROUTER_KEY },
      csrf: false,
    })
    assert.equal(noCsrf.status, 403)
    assert.equal(noCsrf.body.error.code, 'csrf_failed')

    const badOrigin = await client.request('/api/github/model-pool/credentials', {
      method: 'POST',
      body: { provider: 'openrouter', apiKey: OPENROUTER_KEY },
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(badOrigin.status, 403)
    assert.equal(badOrigin.body.error.code, 'origin_rejected')
  } finally {
    await server.close()
  }
})

test('credentials save up to three slots per provider without storing or returning raw keys', async () => {
  const { server, client, mock, actionsKey, logs } = await setupPoolServer()
  try {
    const initial = await client.request('/api/github/model-pool')
    assert.equal(initial.status, 200, JSON.stringify(initial.body))
    assert.equal(initial.body.providers.length, 4)
    assert.equal(initial.body.providers[0].maxCredentials, 3)
    assert.deepEqual(initial.body.providers, listModelProviders())
    for (const provider of initial.body.providers) {
      assert.equal('freeModels' in provider, false)
      assert.equal('defaultModel' in provider, false)
      assert.ok(provider.modelPrefixes.length > 0)
    }
    assert.deepEqual(initial.body.routing, {
      maxAttempts: null,
      fallbackAcrossTags: true,
      attemptTimeoutSeconds: 1800,
    })
    assert.deepEqual(initial.body.credentials, [])
    assert.deepEqual(initial.body.models, [])
    assert.equal(initial.body.projects.length, 1)

    const first = await saveCredential(client, {
      provider: 'openrouter',
      apiKey: OPENROUTER_KEY,
    })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.equal(first.body.stored, true)
    assert.equal(first.body.credential.provider, 'openrouter')
    assert.equal(first.body.credential.slot, 1)
    assert.equal(first.body.credential.secretName, 'OPEN_AGENT_HUB_OPENROUTER_API_KEY')
    assert.equal(first.body.credential.label, 'OpenRouter key 1')
    assert.equal(first.body.credential.keyHint, `sk-or-****${OPENROUTER_KEY.slice(-4)}`)
    assert.equal(first.body.credential.validationStatus, 'valid')
    assert.equal(first.body.results.length, 1)
    assert.equal(first.body.results[0].ok, true)
    assert.equal(first.body.results[0].secretName, 'OPEN_AGENT_HUB_OPENROUTER_API_KEY')
    assertNoSecrets(first.body, [OPENROUTER_KEY])

    const second = await saveCredential(client, {
      provider: 'openrouter',
      label: 'Backup key',
      apiKey: OPENROUTER_KEY_2,
    })
    assert.equal(second.status, 200, JSON.stringify(second.body))
    assert.equal(second.body.credential.slot, 2)
    assert.equal(second.body.credential.secretName, 'OPEN_AGENT_HUB_OPENROUTER_API_KEY_2')
    assert.equal(second.body.credential.label, 'Backup key')
    assertNoSecrets(second.body, [OPENROUTER_KEY_2])

    const third = await saveCredential(client, {
      provider: 'openrouter',
      apiKey: OPENROUTER_KEY_3,
    })
    assert.equal(third.status, 200, JSON.stringify(third.body))
    assert.equal(third.body.credential.slot, 3)
    assert.equal(third.body.credential.secretName, 'OPEN_AGENT_HUB_OPENROUTER_API_KEY_3')

    const full = await saveCredential(client, {
      provider: 'openrouter',
      apiKey: OPENROUTER_ROTATED,
    })
    assert.equal(full.status, 409)
    assert.equal(full.body.error.code, 'credential_slots_full')

    const gemini = await saveCredential(client, {
      provider: 'gemini',
      apiKey: GEMINI_KEY,
    })
    assert.equal(gemini.status, 200, JSON.stringify(gemini.body))
    assert.equal(gemini.body.credential.provider, 'gemini')
    assert.equal(gemini.body.credential.slot, 1)
    assert.equal(gemini.body.credential.secretName, 'OPEN_AGENT_HUB_GEMINI_API_KEY')
    assert.equal(gemini.body.credential.keyHint, `AIza****${GEMINI_KEY.slice(-4)}`)

    assert.equal(mock.state.calls.actionsSecretPut.length, 4)
    assert.ok(mock.state.calls.actionsSecretPut.every(
      (put) => put.owner === 'abdulazizacc' && put.repo === 'open-agent-hub',
    ))
    const savedKeys = mock.state.calls.actionsSecretPut.map((put) => [
      put.secretName,
      actionsKey.decrypt(put.payload.encrypted_value),
    ])
    assert.deepEqual(savedKeys, [
      ['OPEN_AGENT_HUB_OPENROUTER_API_KEY', OPENROUTER_KEY],
      ['OPEN_AGENT_HUB_OPENROUTER_API_KEY_2', OPENROUTER_KEY_2],
      ['OPEN_AGENT_HUB_OPENROUTER_API_KEY_3', OPENROUTER_KEY_3],
      ['OPEN_AGENT_HUB_GEMINI_API_KEY', GEMINI_KEY],
    ])

    const rotated = await saveCredential(client, {
      provider: 'openrouter',
      slot: 1,
      label: 'Rotated key',
      apiKey: OPENROUTER_ROTATED,
    })
    assert.equal(rotated.status, 200, JSON.stringify(rotated.body))
    assert.equal(rotated.body.credential.id, first.body.credential.id)
    assert.equal(rotated.body.credential.slot, 1)
    assert.equal(rotated.body.credential.label, 'Rotated key')
    assert.equal(rotated.body.credential.keyHint, `sk-or-****${OPENROUTER_ROTATED.slice(-4)}`)
    const rotatedPut = mock.state.calls.actionsSecretPut.at(-1)
    assert.equal(rotatedPut.secretName, 'OPEN_AGENT_HUB_OPENROUTER_API_KEY')
    assert.equal(actionsKey.decrypt(rotatedPut.payload.encrypted_value), OPENROUTER_ROTATED)

    const status = await client.request('/api/github/model-pool')
    assert.equal(status.status, 200)
    assert.equal(status.body.credentials.length, 4)
    const projectStatus = status.body.projects[0]
    assert.equal(projectStatus.credentials.length, 4)
    for (const entry of projectStatus.credentials) {
      assert.equal(entry.configured, true)
      assert.equal(entry.error, undefined)
    }
    assert.match(status.body.credentials.map((entry) => entry.keyHint).join(','), /sk-or-\*\*\*\*/)
    const allSecrets = [
      OPENROUTER_KEY,
      OPENROUTER_KEY_2,
      OPENROUTER_KEY_3,
      OPENROUTER_ROTATED,
      GEMINI_KEY,
      actionsKey.publicKeyBase64,
      MOCK_GITHUB_CONFIG.clientSecret,
      MOCK_GITHUB_SECRETS.installationToken,
    ]
    assertNoSecrets(status.body, allSecrets)
    assertNoSecrets(logs.join('\n'), allSecrets)

    // The raw key never reaches SQLite; only metadata and a masked hint do.
    const dbPath = server.dbPath
    const header = readFileSync(dbPath)
    for (const secret of [OPENROUTER_KEY, OPENROUTER_KEY_2, OPENROUTER_KEY_3, OPENROUTER_ROTATED, GEMINI_KEY]) {
      assert.equal(header.includes(Buffer.from(secret)), false)
    }
  } finally {
    await server.close()
  }
})

test('credential input validation rejects unsupported fields, providers, slots, and keys', async () => {
  const { server, client } = await setupPoolServer()
  try {
    const cases = [
      [{ provider: 'openrouter', apiKey: OPENROUTER_KEY, extra: true }, '_form', 422],
      [{ provider: 'openai', apiKey: OPENROUTER_KEY }, 'provider', 422],
      [{ provider: 'opencode', apiKey: OPENROUTER_KEY }, 'apiKey', 422],
      [{ provider: 'gemini', apiKey: OPENROUTER_KEY }, 'apiKey', 422],
      [{ provider: 'openrouter', apiKey: GEMINI_KEY }, 'apiKey', 422],
      [{ provider: 'openrouter', apiKey: 'short' }, 'apiKey', 422],
      [{ provider: 'openrouter', apiKey: `${OPENROUTER_KEY} with space` }, 'apiKey', 422],
      [{ provider: 'openrouter', apiKey: OPENROUTER_KEY, slot: 0 }, 'slot', 422],
      [{ provider: 'openrouter', apiKey: OPENROUTER_KEY, slot: 4 }, 'slot', 422],
      [{ provider: 'openrouter', apiKey: OPENROUTER_KEY, slot: '1' }, 'slot', 422],
      [{ provider: 'openrouter', apiKey: OPENROUTER_KEY, label: 123 }, 'label', 422],
      [{ provider: 'openrouter', apiKey: OPENROUTER_KEY, label: 'x'.repeat(81) }, 'label', 422],
      [{ provider: 'openrouter', apiKey: OPENROUTER_KEY, label: 'bad\nlabel' }, 'label', 422],
    ]
    for (const [body, field, expectedStatus] of cases) {
      const response = await saveCredential(client, body)
      assert.equal(response.status, expectedStatus, JSON.stringify(body))
      assert.equal(response.body.error.code, 'validation_failed')
      assert.ok(response.body.error.fields?.[field], `expected field error ${field}`)
      assertNoSecrets(response.body, [OPENROUTER_KEY, GEMINI_KEY])
    }
    assert.equal((await client.request('/api/github/model-pool')).body.credentials.length, 0)
  } finally {
    await server.close()
  }
})

test('model pool discovery validates input and returns live catalog results without echoing keys', async () => {
  const calls = []
  let nextResponse = mockProviderResponse(200, {
    data: [
      { id: 'acme/paid', name: 'Acme Paid', pricing: { prompt: '0.01', completion: '0.01' } },
      { id: 'acme/coder:free', name: 'Acme Coder', pricing: { prompt: '0', completion: '0' } },
    ],
  })
  const modelFetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return nextResponse
  }
  const { server, client } = await setupPoolServer({ modelFetch })
  try {
    for (const [body, field] of [
      [{ provider: 'openrouter', apiKey: OPENROUTER_KEY, extra: true }, '_form'],
      [{}, 'provider'],
      [{ provider: 'unknown', apiKey: OPENROUTER_KEY }, 'provider'],
      [{ provider: 'openrouter', apiKey: GEMINI_KEY }, 'apiKey'],
      [{ provider: 'openrouter', apiKey: 123 }, 'apiKey'],
      [{ provider: 'openrouter', apiKey: 'short' }, 'apiKey'],
    ]) {
      const response = await client.request('/api/github/model-pool/discover', {
        method: 'POST',
        body,
      })
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.equal(response.body.error.code, 'validation_failed')
      assert.ok(response.body.error.fields?.[field], `expected field ${field}`)
      assertNoSecrets(response.body, [OPENROUTER_KEY, GEMINI_KEY])
    }
    assert.equal(calls.length, 0)

    const discovered = await client.request('/api/github/model-pool/discover', {
      method: 'POST',
      body: { provider: 'openrouter', apiKey: OPENROUTER_KEY },
    })
    assert.equal(discovered.status, 200, JSON.stringify(discovered.body))
    assert.equal(discovered.body.ok, true)
    assert.deepEqual(
      discovered.body.models.map((entry) => entry.modelId),
      ['openrouter/acme/coder:free', 'openrouter/acme/paid'],
    )
    assert.equal(calls.at(-1).url, 'https://openrouter.ai/api/v1/models')
    assert.equal(calls.at(-1).init.headers.Authorization, `Bearer ${OPENROUTER_KEY}`)
    assertNoSecrets(discovered.body, [OPENROUTER_KEY])

    const missingKey = await client.request('/api/github/model-pool/discover', {
      method: 'POST',
      body: { provider: 'gemini' },
    })
    assert.equal(missingKey.status, 200)
    assert.equal(missingKey.body.ok, false)
    assert.equal(missingKey.body.code, 'invalid_key')

    nextResponse = mockProviderResponse(200, {
      models: [{ name: 'models/gemini-live', displayName: 'Gemini Live' }],
    })
    const geminiDiscovered = await client.request('/api/github/model-pool/discover', {
      method: 'POST',
      body: { provider: 'gemini', apiKey: GEMINI_KEY },
    })
    assert.equal(geminiDiscovered.status, 200, JSON.stringify(geminiDiscovered.body))
    assert.deepEqual(geminiDiscovered.body.models, [
      { modelId: 'google/gemini-live', label: 'Gemini Live', isFree: true },
    ])

    nextResponse = mockProviderResponse(200, {
      data: [{ id: 'meta/llama-live', name: 'Llama Live' }],
    })
    const nvidiaDiscovered = await client.request('/api/github/model-pool/discover', {
      method: 'POST',
      body: { provider: 'nvidia', apiKey: NVIDIA_KEY },
    })
    assert.equal(nvidiaDiscovered.status, 200, JSON.stringify(nvidiaDiscovered.body))
    assert.deepEqual(nvidiaDiscovered.body.models, [
      { modelId: 'nvidia/meta/llama-live', label: 'Llama Live', isFree: true },
    ])

    nextResponse = mockProviderResponse(401, { error: 'invalid api key' })
    const rejected = await client.request('/api/github/model-pool/discover', {
      method: 'POST',
      body: { provider: 'openrouter', apiKey: OPENROUTER_KEY },
    })
    assert.equal(rejected.status, 200)
    assert.equal(rejected.body.ok, false)
    assert.equal(rejected.body.code, 'invalid_key')
    assertNoSecrets(rejected.body, [OPENROUTER_KEY])
  } finally {
    await server.close()
  }
})

test('model pool manages multiple models per provider and routing settings', async () => {
  const { server, client } = await setupPoolServer()
  try {
    const orCredential = await saveCredential(client, {
      provider: 'openrouter',
      apiKey: OPENROUTER_KEY,
    })
    const geminiCredential = await saveCredential(client, {
      provider: 'gemini',
      apiKey: GEMINI_KEY,
    })
    assert.equal(orCredential.status, 200)
    assert.equal(geminiCredential.status, 200)

    const first = await addModel(client, {
      provider: 'openrouter',
      modelId: OPENROUTER_MODEL,
      displayName: '  DeepSeek Flash  ',
      credentialId: orCredential.body.credential.id,
      priority: 10,
      tags: ['Coding', 'coding', 'review'],
    })
    assert.equal(first.status, 201, JSON.stringify(first.body))
    assert.equal(first.body.model.displayName, 'DeepSeek Flash')
    assert.equal(first.body.model.enabled, true)
    assert.equal(first.body.model.priority, 10)
    assert.deepEqual(first.body.model.tags, ['coding', 'review'])

    const second = await addModel(client, {
      provider: 'openrouter',
      modelId: OPENROUTER_MODEL_2,
      credentialId: orCredential.body.credential.id,
      priority: 30,
      tags: ['planning'],
    })
    assert.equal(second.status, 201, JSON.stringify(second.body))
    assert.equal(second.body.model.displayName, OPENROUTER_MODEL_2)
    assert.equal(second.body.model.enabled, true)

    const geminiModel = await addModel(client, {
      provider: 'gemini',
      modelId: GEMINI_MODEL,
      displayName: 'Gemini Flash',
      credentialId: geminiCredential.body.credential.id,
      priority: 20,
      tags: ['coding', 'fast'],
    })
    assert.equal(geminiModel.status, 201, JSON.stringify(geminiModel.body))

    const duplicate = await addModel(client, {
      provider: 'openrouter',
      modelId: OPENROUTER_MODEL,
      credentialId: orCredential.body.credential.id,
    })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.error.code, 'model_exists')

    const mismatch = await addModel(client, {
      provider: 'gemini',
      modelId: GEMINI_MODEL,
      credentialId: orCredential.body.credential.id,
    })
    assert.equal(mismatch.status, 422)
    assert.equal(mismatch.body.error.code, 'validation_failed')
    assert.match(mismatch.body.error.fields.credentialId, /different provider/)

    const missingCredential = await addModel(client, {
      provider: 'openrouter',
      modelId: 'openrouter/other/model',
      credentialId: 'mcr_missing',
    })
    assert.equal(missingCredential.status, 422)
    assert.ok(missingCredential.body.error.fields.credentialId)

    const invalidModelId = await addModel(client, {
      provider: 'openrouter',
      modelId: 'google/gemini-3.8-flash',
      credentialId: orCredential.body.credential.id,
    })
    assert.equal(invalidModelId.status, 422)
    assert.ok(invalidModelId.body.error.fields.modelId)

    const invalidTags = await addModel(client, {
      provider: 'openrouter',
      modelId: 'openrouter/other/model',
      credentialId: orCredential.body.credential.id,
      tags: ['not-a-real-tag'],
    })
    assert.equal(invalidTags.status, 422)
    assert.ok(invalidTags.body.error.fields.tags)

    const invalidPriority = await addModel(client, {
      provider: 'openrouter',
      modelId: 'openrouter/other/model',
      credentialId: orCredential.body.credential.id,
      priority: -1,
    })
    assert.equal(invalidPriority.status, 422)
    assert.ok(invalidPriority.body.error.fields.priority)

    const unknownField = await addModel(client, {
      provider: 'openrouter',
      modelId: 'openrouter/other/model',
      credentialId: orCredential.body.credential.id,
      apiKey: OPENROUTER_KEY,
    })
    assert.equal(unknownField.status, 422)
    assert.equal(unknownField.body.error.fields._form, 'Request body contains an unsupported field.')
    assertNoSecrets(unknownField.body, [OPENROUTER_KEY])

    const patch = await client.request(
      `/api/github/model-pool/models/${first.body.model.id}`,
      {
        method: 'PATCH',
        body: { enabled: false, priority: 5, tags: ['docs'], displayName: 'Paused model' },
      },
    )
    assert.equal(patch.status, 200, JSON.stringify(patch.body))
    assert.equal(patch.body.model.enabled, false)
    assert.equal(patch.body.model.priority, 5)
    assert.deepEqual(patch.body.model.tags, ['docs'])
    assert.equal(patch.body.model.displayName, 'Paused model')

    const badPatch = await client.request(
      `/api/github/model-pool/models/${first.body.model.id}`,
      {
        method: 'PATCH',
        body: { provider: 'openrouter' },
      },
    )
    assert.equal(badPatch.status, 422)
    assert.equal(badPatch.body.error.fields._form, 'Request body contains an unsupported field.')

    const emptyPatch = await client.request(
      `/api/github/model-pool/models/${first.body.model.id}`,
      { method: 'PATCH', body: {} },
    )
    assert.equal(emptyPatch.status, 422)

    const missingPatch = await client.request('/api/github/model-pool/models/mdl_missing', {
      method: 'PATCH',
      body: { enabled: true },
    })
    assert.equal(missingPatch.status, 404)
    assert.equal(missingPatch.body.error.code, 'model_not_found')

    const routingDefault = await client.request('/api/github/model-pool/routing', {
      method: 'PUT',
      body: { fallbackAcrossTags: false, attemptTimeoutSeconds: 120 },
    })
    assert.equal(routingDefault.status, 200, JSON.stringify(routingDefault.body))
    assert.equal(routingDefault.body.routing.maxAttempts, null)
    assert.equal(routingDefault.body.routing.fallbackAcrossTags, false)
    assert.equal(routingDefault.body.routing.attemptTimeoutSeconds, 120)
    assert.ok(routingDefault.body.routing.updatedAt)

    const overBudget = await client.request('/api/github/model-pool/routing', {
      method: 'PUT',
      body: { attemptTimeoutSeconds: 3600 },
    })
    assert.equal(overBudget.status, 200)
    assert.equal(overBudget.body.routing.attemptTimeoutSeconds, 3600)

    const routingPartial = await client.request('/api/github/model-pool/routing', {
      method: 'PUT',
      body: { fallbackAcrossTags: false },
    })
    assert.equal(routingPartial.status, 200)
    assert.equal(routingPartial.body.routing.maxAttempts, null)
    assert.equal(routingPartial.body.routing.fallbackAcrossTags, false)
    assert.equal(routingPartial.body.routing.attemptTimeoutSeconds, 3600)

    for (const body of [
      {},
      { maxAttempts: 0 },
      { maxAttempts: 6 },
      { maxAttempts: 1.5 },
      { fallbackAcrossTags: 'yes' },
      { attemptTimeoutSeconds: 29 },
      { attemptTimeoutSeconds: 3601 },
      { maxAttempts: 5, attemptTimeoutSeconds: 3600 },
      { extra: true },
      { apiKey: OPENROUTER_KEY },
    ]) {
      const response = await client.request('/api/github/model-pool/routing', {
        method: 'PUT',
        body,
      })
      assert.equal(response.status, 422, JSON.stringify(body))
      assertNoSecrets(response.body, [OPENROUTER_KEY])
    }

    const removed = await client.request(
      `/api/github/model-pool/models/${second.body.model.id}`,
      { method: 'DELETE' },
    )
    assert.equal(removed.status, 200)
    assert.deepEqual(removed.body, { ok: true })
    const removedAgain = await client.request(
      `/api/github/model-pool/models/${second.body.model.id}`,
      { method: 'DELETE' },
    )
    assert.equal(removedAgain.status, 404)

    const status = await client.request('/api/github/model-pool')
    assert.equal(status.status, 200)
    assert.equal(status.body.models.length, 2)
    assert.equal(status.body.routing.maxAttempts, null)
    assertNoSecrets(status.body, [OPENROUTER_KEY, GEMINI_KEY])
  } finally {
    await server.close()
  }
})

test('model connection test distinguishes config errors from temporary provider failures', async () => {
  const calls = []
  let nextResponse = null
  const modelFetch = async (url, init) => {
    calls.push({ url: String(url), init })
    if (nextResponse instanceof Error) throw nextResponse
    return nextResponse
  }
  const { server, client, logs } = await setupPoolServer({ modelFetch })
  try {
    const credential = await saveCredential(client, {
      provider: 'openrouter',
      apiKey: OPENROUTER_KEY,
    })
    assert.equal(credential.status, 200)
    const model = await addModel(client, {
      provider: 'openrouter',
      modelId: OPENROUTER_MODEL,
      displayName: 'DeepSeek Flash',
      credentialId: credential.body.credential.id,
      tags: ['coding'],
    })
    assert.equal(model.status, 201)

    nextResponse = mockProviderResponse(200, {
      data: [{ id: 'deepseek/deepseek-v4.1-flash' }],
    })
    const ok = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: {
        provider: 'openrouter',
        model: OPENROUTER_MODEL,
        apiKey: OPENROUTER_KEY,
        credentialId: credential.body.credential.id,
        modelEntryId: model.body.model.id,
      },
    })
    assert.equal(ok.status, 200, JSON.stringify(ok.body))
    assert.equal(ok.body.ok, true)
    assert.equal(ok.body.code, 'ok')
    assert.equal(ok.body.temporary, false)
    assert.equal(ok.body.provider, 'openrouter')
    assert.equal(ok.body.model, OPENROUTER_MODEL)
    assert.match(ok.body.checkedAt, /^\d{4}-\d{2}-\d{2}T/)
    assert.equal(calls.at(-1).url, 'https://openrouter.ai/api/v1/models')
    assert.equal(calls.at(-1).init.method, 'GET')
    assert.equal(calls.at(-1).init.headers.Authorization, `Bearer ${OPENROUTER_KEY}`)
    assertNoSecrets(ok.body, [OPENROUTER_KEY])

    let status = await client.request('/api/github/model-pool')
    assert.equal(
      status.body.credentials.find((entry) => entry.id === credential.body.credential.id)
        .validationStatus,
      'valid',
    )
    assert.equal(
      status.body.models.find((entry) => entry.id === model.body.model.id).validationStatus,
      'valid',
    )

    // Invalid key: configuration error, not temporary.
    nextResponse = mockProviderResponse(401, { error: 'invalid api key' })
    const invalidKey = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: {
        provider: 'openrouter',
        model: OPENROUTER_MODEL,
        apiKey: OPENROUTER_KEY,
        credentialId: credential.body.credential.id,
        modelEntryId: model.body.model.id,
      },
    })
    assert.equal(invalidKey.status, 200)
    assert.equal(invalidKey.body.ok, false)
    assert.equal(invalidKey.body.code, 'invalid_key')
    assert.equal(invalidKey.body.temporary, false)
    assert.match(invalidKey.body.message, /rejected the API key/)
    assertNoSecrets(invalidKey.body, [OPENROUTER_KEY])

    status = await client.request('/api/github/model-pool')
    assert.equal(
      status.body.credentials.find((entry) => entry.id === credential.body.credential.id)
        .validationStatus,
      'invalid',
    )
    assert.equal(
      status.body.models.find((entry) => entry.id === model.body.model.id).validationStatus,
      'invalid',
    )

    // Rate limit: temporary provider failure, validation stays unknown.
    nextResponse = mockProviderResponse(429, { error: 'rate limit' })
    const rateLimited = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: {
        provider: 'openrouter',
        model: OPENROUTER_MODEL,
        apiKey: OPENROUTER_KEY,
        credentialId: credential.body.credential.id,
      },
    })
    assert.equal(rateLimited.body.ok, false)
    assert.equal(rateLimited.body.code, 'provider_rate_limited')
    assert.equal(rateLimited.body.temporary, true)
    status = await client.request('/api/github/model-pool')
    assert.equal(
      status.body.credentials.find((entry) => entry.id === credential.body.credential.id)
        .validationStatus,
      'unknown',
    )

    // Model missing from the provider model list.
    nextResponse = mockProviderResponse(200, { data: [{ id: 'other/model' }] })
    const unavailable = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
    })
    assert.equal(unavailable.body.ok, false)
    assert.equal(unavailable.body.code, 'model_unavailable')
    assert.equal(unavailable.body.temporary, false)

    // 5xx, malformed body, network error, and timeout are temporary failures.
    nextResponse = mockProviderResponse(503, { error: 'unavailable' })
    const serverError = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
    })
    assert.equal(serverError.body.ok, false)
    assert.equal(serverError.body.code, 'provider_unreachable')
    assert.equal(serverError.body.temporary, true)

    nextResponse = { status: 200, ok: true, json: async () => { throw new Error('bad json') } }
    const badJson = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
    })
    assert.equal(badJson.body.ok, false)
    assert.equal(badJson.body.code, 'provider_error')
    assert.equal(badJson.body.temporary, true)

    nextResponse = new Error(`connect failed for ${OPENROUTER_KEY}`)
    const unreachable = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
    })
    assert.equal(unreachable.body.ok, false)
    assert.equal(unreachable.body.code, 'provider_unreachable')
    assert.equal(unreachable.body.temporary, true)
    assertNoSecrets(unreachable.body, [OPENROUTER_KEY])

    const aborted = new Error('aborted')
    aborted.name = 'AbortError'
    nextResponse = aborted
    const timedOut = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: { provider: 'openrouter', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY },
    })
    assert.equal(timedOut.body.ok, false)
    assert.equal(timedOut.body.code, 'provider_timeout')
    assert.equal(timedOut.body.temporary, true)

    // Gemini probe uses x-goog-api-key and reports missing models as config errors.
    nextResponse = mockProviderResponse(200, { name: 'models/gemini-3.8-flash' })
    const gemini = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: { provider: 'gemini', model: GEMINI_MODEL, apiKey: GEMINI_KEY },
    })
    assert.equal(gemini.body.ok, true)
    assert.equal(gemini.body.code, 'ok')
    assert.equal(calls.at(-1).url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash')
    assert.equal(calls.at(-1).init.headers['x-goog-api-key'], GEMINI_KEY)

    nextResponse = mockProviderResponse(404, { error: 'not found' })
    const geminiMissing = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: { provider: 'gemini', model: GEMINI_MODEL, apiKey: GEMINI_KEY },
    })
    assert.equal(geminiMissing.body.ok, false)
    assert.equal(geminiMissing.body.code, 'model_unavailable')
    assert.equal(geminiMissing.body.temporary, false)

    nextResponse = mockProviderResponse(403, { error: 'forbidden' })
    const geminiInvalid = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: { provider: 'gemini', model: GEMINI_MODEL, apiKey: GEMINI_KEY },
    })
    assert.equal(geminiInvalid.body.ok, false)
    assert.equal(geminiInvalid.body.code, 'invalid_key')
    assert.equal(geminiInvalid.body.temporary, false)

    const callsBeforeValidation = calls.length
    for (const [body, field] of [
      [{ provider: 'openrouter', model: OPENROUTER_MODEL }, 'apiKey'],
      [{ provider: 'openrouter', model: 'bad-model', apiKey: OPENROUTER_KEY }, 'model'],
      [{ provider: 'unknown', model: OPENROUTER_MODEL, apiKey: OPENROUTER_KEY }, 'provider'],
      [
        {
          provider: 'openrouter',
          model: OPENROUTER_MODEL,
          apiKey: OPENROUTER_KEY,
          extra: 'value',
        },
        '_form',
      ],
    ]) {
      const response = await client.request('/api/github/model-pool/test', {
        method: 'POST',
        body,
      })
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.ok(response.body.error.fields?.[field], `expected field ${field}`)
    }
    assert.equal(calls.length, callsBeforeValidation)

    assertNoSecrets(logs.join('\n'), [OPENROUTER_KEY, GEMINI_KEY, GEMINI_KEY.slice(-4)])
  } finally {
    await server.close()
  }
})

test('OpenCode credentials use the OpenCode secret and connection test', async () => {
  const calls = []
  let nextResponse = null
  const modelFetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return nextResponse
  }
  const { server, client, mock, actionsKey, logs } = await setupPoolServer({ modelFetch })
  try {
    const credential = await saveCredential(client, {
      provider: 'opencode',
      apiKey: OPENCODE_KEY,
    })
    assert.equal(credential.status, 200, JSON.stringify(credential.body))
    assert.equal(credential.body.credential.provider, 'opencode')
    assert.equal(credential.body.credential.slot, 1)
    assert.equal(credential.body.credential.secretName, OPENCODE_SECRET_NAME)
    assert.equal(
      credential.body.credential.keyHint,
      `oc_sk_****${OPENCODE_KEY.slice(-4)}`,
    )
    assertNoSecrets(credential.body, [OPENCODE_KEY])
    assert.equal(mock.state.calls.actionsSecretPut[0].secretName, OPENCODE_SECRET_NAME)
    assert.equal(
      actionsKey.decrypt(mock.state.calls.actionsSecretPut[0].payload.encrypted_value),
      OPENCODE_KEY,
    )

    const model = await addModel(client, {
      provider: 'opencode',
      modelId: OPENCODE_MODEL,
      displayName: 'DeepSeek V4.1 Flash Free',
      credentialId: credential.body.credential.id,
      tags: ['coding'],
    })
    assert.equal(model.status, 201, JSON.stringify(model.body))

    nextResponse = mockProviderResponse(200, {
      data: [{ id: 'deepseek-v4.1-flash-free' }],
    })
    const ok = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: {
        provider: 'opencode',
        model: OPENCODE_MODEL,
        apiKey: OPENCODE_KEY,
        credentialId: credential.body.credential.id,
        modelEntryId: model.body.model.id,
      },
    })
    assert.equal(ok.status, 200, JSON.stringify(ok.body))
    assert.equal(ok.body.ok, true)
    assert.equal(ok.body.code, 'ok')
    assert.equal(ok.body.provider, 'opencode')
    assert.equal(ok.body.model, OPENCODE_MODEL)
    assert.equal(calls.at(-1).url, 'https://opencode.ai/inference/v1/models')
    assert.equal(calls.at(-1).init.method, 'GET')
    assert.equal(calls.at(-1).init.headers.Authorization, `Bearer ${OPENCODE_KEY}`)
    assertNoSecrets(ok.body, [OPENCODE_KEY])

    nextResponse = mockProviderResponse(401, { error: 'invalid api key' })
    const invalid = await client.request('/api/github/model-pool/test', {
      method: 'POST',
      body: {
        provider: 'opencode',
        model: OPENCODE_MODEL,
        apiKey: OPENCODE_KEY,
      },
    })
    assert.equal(invalid.status, 200)
    assert.equal(invalid.body.ok, false)
    assert.equal(invalid.body.code, 'invalid_key')
    assert.equal(invalid.body.temporary, false)
    assert.match(invalid.body.message, /rejected the API key/)
    assertNoSecrets(invalid.body, [OPENCODE_KEY])
    assertNoSecrets(logs.join('\n'), [OPENCODE_KEY])
  } finally {
    await server.close()
  }
})

test('provider metadata exposes no hardcoded models and requires explicit model ids', () => {
  const providers = listModelProviders()
  assert.deepEqual(
    providers.map((provider) => provider.id),
    ['opencode', 'openrouter', 'gemini', 'nvidia'],
  )
  for (const provider of providers) {
    assert.equal('freeModels' in provider, false)
    assert.equal('defaultModel' in provider, false)
    assert.ok(provider.modelPrefixes.length > 0)
    assert.equal(normalizeModelForProvider(provider.id, undefined), null)
    assert.equal(normalizeModelForProvider(provider.id, ''), null)
    assert.equal(normalizeModelForProvider(provider.id, '   '), null)
    assert.equal(normalizeModelForProvider(provider.id, 'unprefixed-model'), null)
  }
  assert.equal(
    normalizeModelForProvider('opencode', 'opencode/custom-manual-model'),
    'opencode/custom-manual-model',
  )
  assert.equal(
    normalizeModelForProvider('openrouter', 'openrouter/custom/manual-model'),
    'openrouter/custom/manual-model',
  )
  assert.equal(
    normalizeModelForProvider('gemini', 'google/gemini-custom-model'),
    'google/gemini-custom-model',
  )
  assert.equal(
    normalizeModelForProvider('gemini', 'gemini/gemini-custom-model'),
    'google/gemini-custom-model',
  )
  assert.equal(normalizeModelForProvider('openrouter', OPENCODE_MODEL), null)
})

test('catalog reconciliation imports free models where priced and all free-tier provider models', () => {
  const geminiFreeTier = planCatalogReconciliation({
    providerId: 'gemini',
    discovered: {
      ok: true,
      models: [{ modelId: 'google/gemini-custom-model', label: 'Gemini Custom', isFree: false }],
    },
    existingModels: [],
  })
  assert.equal(geminiFreeTier.applied, true)
  assert.deepEqual(
    geminiFreeTier.newModels.map((entry) => entry.modelId),
    ['google/gemini-custom-model'],
  )
  assert.equal(geminiFreeTier.catalogSize, 1)

  const nvidiaFreeTier = planCatalogReconciliation({
    providerId: 'nvidia',
    discovered: {
      ok: true,
      models: [
        { modelId: 'nvidia/meta/llama-live', label: 'Llama Live', isFree: false },
        { modelId: 'nvidia/mistralai/mistral-live', label: 'Mistral Live', isFree: false },
      ],
    },
    existingModels: [],
  })
  assert.equal(nvidiaFreeTier.applied, true)
  assert.deepEqual(
    nvidiaFreeTier.newModels.map((entry) => entry.modelId),
    ['nvidia/meta/llama-live', 'nvidia/mistralai/mistral-live'],
  )

  const mixed = planCatalogReconciliation({
    providerId: 'openrouter',
    discovered: {
      ok: true,
      models: [
        { modelId: 'openrouter/acme/paid', label: 'Paid', isFree: false },
        { modelId: 'openrouter/acme/free:free', label: 'Free', isFree: true },
      ],
    },
    existingModels: [
      {
        id: 'mdl_existing',
        provider: 'openrouter',
        modelId: 'openrouter/acme/paid',
        validationStatus: 'unknown',
      },
    ],
  })
  assert.deepEqual(
    mixed.newModels.map((entry) => entry.modelId),
    ['openrouter/acme/free:free'],
  )
  assert.equal(mixed.staleModels.length, 0)

  const manyFree = planCatalogReconciliation({
    providerId: 'openrouter',
    discovered: {
      ok: true,
      models: Array.from({ length: MAX_DISCOVERED_MODEL_IMPORTS + 5 }, (_, index) => ({
        modelId: `openrouter/acme/model-${index}:free`,
        label: `Free ${index}`,
        isFree: true,
      })),
    },
    existingModels: [],
  })
  assert.equal(manyFree.newModels.length, MAX_DISCOVERED_MODEL_IMPORTS)

  const failedFetch = planCatalogReconciliation({
    providerId: 'openrouter',
    discovered: { ok: false, models: [] },
    existingModels: [],
  })
  assert.equal(failedFetch.applied, false)
  assert.equal(failedFetch.newModels.length, 0)
})

test('UI panels render configured and disabled states and separate configuration from temporary failures', () => {
  const readDirFiles = (dirUrl) =>
    readdirSync(dirUrl)
      .sort()
      .map((name) => readFileSync(new URL(name, dirUrl), 'utf8'))
  const panel = [
    readFileSync(new URL('../src/components/ModelKeyPanel.tsx', import.meta.url), 'utf8'),
    ...readDirFiles(new URL('../src/components/model-keys/', import.meta.url)),
    readFileSync(new URL('../src/hooks/useModelPool.ts', import.meta.url), 'utf8'),
    ...readDirFiles(new URL('../src/hooks/modelPool/', import.meta.url)),
  ].join('\n')
  assert.match(panel, /Model pool ready/)
  assert.match(panel, /No provider keys saved/)
  assert.match(panel, /No enabled models/)
  assert.match(panel, /Disabled/)
  assert.match(panel, /Enabled for routing/)
  assert.match(panel, /Configuration problem/)
  assert.match(panel, /Temporary provider failure/)
  assert.match(panel, /type="password"/)
  assert.match(panel, /apiKey: ''/)
  assert.match(panel, /fetches that provider&apos;s live\s+model catalog/)
  assert.match(panel, /imports live models automatically/)
  assert.match(panel, /free or zero-price models/)
  assert.match(panel, /free-tier providers/)
  assert.match(panel, /Fetch live models/)
  assert.match(panel, /free-tier models/)
  assert.match(panel, /free-tier provider model id by hand/)
  assert.match(panel, /entry\.isFree/)
  assert.match(panel, /modelIdHint/)
  assert.match(panel, /datalist/)
  assert.equal(/freeModelsForProvider|defaultModel|Use a free model/.test(panel), false)
  assert.equal(/DeepSeek|Gemini Flash|llama|flint/i.test(panel), false)
  assert.equal(/localStorage|sessionStorage/.test(panel), false)

  const apiKeysPage = readFileSync(
    new URL('../src/pages/ApiKeysPage.tsx', import.meta.url),
    'utf8',
  )
  assert.match(apiKeysPage, /No model IDs are hardcoded/)
  assert.match(apiKeysPage, /imports live models automatically/)
  assert.match(apiKeysPage, /free-tier providers/)
  assert.equal(/deepseek|free models such/i.test(apiKeysPage), false)

  const taskDetail = [
    readFileSync(new URL('../src/pages/TaskDetailPage.tsx', import.meta.url), 'utf8'),
    readFileSync(new URL('../src/components/TaskRoutingSections.tsx', import.meta.url), 'utf8'),
  ].join('\n')
  assert.match(taskDetail, /Model routing/)
  assert.match(taskDetail, /Selected model/)
  assert.match(taskDetail, /Provider rate limit/)
  assert.match(taskDetail, /No model completed this task/)
})

test('0006 model pool migration is repeatable and preserves existing configuration', () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const file of [
      '0001_initial.sql',
      '0002_github.sql',
      '0003_execution_runs.sql',
      '0004_execution_callback_nonces.sql',
      '0005_agent_config.sql',
    ]) {
      db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'))
    }
    db.prepare(
      'INSERT INTO agent_config (id, provider, model, updated_at) VALUES (1, ?, ?, ?)',
    ).run('openrouter', OPENROUTER_MODEL, '2026-01-01T00:00:00.000Z')

    const migration = readFileSync(
      new URL('../migrations/0006_model_pool.sql', import.meta.url),
      'utf8',
    )
    db.exec(migration)
    db.exec(migration)

    const legacy = db
      .prepare('SELECT provider, model FROM agent_config WHERE id = 1')
      .get()
    assert.deepEqual({ ...legacy }, { provider: 'openrouter', model: OPENROUTER_MODEL })

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('model_credentials', 'agent_models', 'agent_routing', 'execution_run_routing') ORDER BY name",
      )
      .all()
      .map((row) => row.name)
    assert.deepEqual(tables, [
      'agent_models',
      'agent_routing',
      'execution_run_routing',
      'model_credentials',
    ])

    // Existing databases without a routing row get normalized defaults.
    const routing = getAgentRouting(db)
    assert.deepEqual(routing, {
      maxAttempts: null,
      fallbackAcrossTags: true,
      attemptTimeoutSeconds: 1800,
    })
    setAgentRouting(db, { maxAttempts: 2, fallbackAcrossTags: false, attemptTimeoutSeconds: 90 })
    assert.equal(getAgentRouting(db).maxAttempts, 2)

    // Apply the migration once more after data exists to prove it is idempotent.
    db.prepare(
      'INSERT INTO model_credentials (id, provider, slot, label, key_hint, validation_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      'mcr_mig',
      'openrouter',
      1,
      'Migrated',
      'sk-or-****1234',
      'unknown',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    )
    db.exec(migration)
    assert.equal(db.prepare('SELECT count(*) AS count FROM model_credentials').get().count, 1)
  } finally {
    db.close()
  }
})

test('database accessors round-trip model pool rows without secrets', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'oah-model-pool-db-'))
  const db = openDatabase(join(tempDir, 'test.sqlite'))
  try {
    db.prepare(
      'INSERT INTO model_credentials (id, provider, slot, label, key_hint, validation_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      'mcr_1',
      'openrouter',
      1,
      'Primary',
      'sk-or-****9999',
      'valid',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    )
    db.prepare(
      `INSERT INTO agent_models (
         id, provider, model_id, display_name, credential_id, enabled, priority, tags,
         validation_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'mdl_1',
      'openrouter',
      OPENROUTER_MODEL,
      'DeepSeek Flash',
      'mcr_1',
      1,
      10,
      JSON.stringify(['coding']),
      'valid',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    )
    assert.equal(getModelCredential(db, 'mcr_1').keyHint, 'sk-or-****9999')
    assert.equal(listModelCredentials(db).length, 1)
    const models = listAgentModels(db)
    assert.equal(models.length, 1)
    assert.deepEqual(models[0].tags, ['coding'])
    assert.equal(JSON.stringify(models).includes(OPENROUTER_KEY), false)

    const savedHealth = saveModelHealth(db, {
      provider: 'openrouter',
      modelId: OPENROUTER_MODEL,
      slot: 1,
      successes: 1,
      failures: 2,
      consecutiveFailures: 0,
      lastOutcome: 'succeeded',
      lastReason: 'completed',
      lastFailureAt: '2026-01-01T00:00:00.000Z',
      cooldownUntil: null,
      updatedAt: '2026-01-02T00:00:00.000Z',
    })
    assert.equal(savedHealth.modelId, OPENROUTER_MODEL)
    assert.equal(
      getModelHealth(db, { provider: 'openrouter', modelId: OPENROUTER_MODEL, slot: 1 }).successes,
      1,
    )
    assert.equal(listModelHealth(db).length, 1)
    saveModelHealth(db, {
      ...savedHealth,
      failures: 3,
      cooldownUntil: '2026-01-03T00:00:00.000Z',
    })
    const updatedHealth = getModelHealth(db, {
      provider: 'openrouter',
      modelId: OPENROUTER_MODEL,
      slot: 1,
    })
    assert.equal(updatedHealth.failures, 3)
    assert.equal(updatedHealth.cooldownUntil, '2026-01-03T00:00:00.000Z')
    assert.equal(listModelHealth(db).length, 1)
  } finally {
    db.close()
    rmSync(tempDir, { recursive: true, force: true })
  }
})
