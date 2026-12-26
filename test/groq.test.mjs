import assert from 'node:assert/strict'
import test from 'node:test'
import {
  GROQ_DEFAULT_BASE_URL,
  GROQ_DEFAULT_TEXT_MODEL,
  GROQ_DEFAULT_TRANSCRIBE_MODEL,
  GROQ_MAX_COMPLETION_TOKENS,
  MAX_AUDIO_BYTES,
  resolveGroqConfig,
} from '../server/groq.mjs'
import { createClient, startTestServer } from './helpers.mjs'
import {
  MOCK_GROQ_KEY,
  SAMPLE_AUDIO,
  SAMPLE_AUDIO_BASE64,
  sendMockGroqJson,
  startMockGroqServer,
} from './groq-helpers.mjs'

function createLogCollector() {
  const entries = []
  return {
    entries,
    logger: {
      error(...args) {
        entries.push(
          args
            .map((value) =>
              value instanceof Error ? `${value.name}: ${value.message}` : String(value),
            )
            .join(' '),
        )
      },
    },
  }
}

async function setupGroq({ handler, logger, ...serverOptions } = {}) {
  const mock = await startMockGroqServer(handler)
  const logCollector = createLogCollector()
  const server = await startTestServer({
    groqApiKey: MOCK_GROQ_KEY,
    groqBaseUrl: mock.baseUrl,
    logger: logger ?? logCollector.logger,
    ...serverOptions,
  })
  const client = createClient(server.baseUrl)
  const login = await client.login()
  assert.equal(login.status, 200, JSON.stringify(login.body))
  return {
    mock,
    server,
    client,
    logs: logCollector.entries,
    async close() {
      await server.close()
      await mock.close()
    },
  }
}

test('Groq config resolves defaults, environment values, and explicit options', () => {
  const defaults = resolveGroqConfig({}, {})
  assert.equal(defaults.apiKey, null)
  assert.equal(defaults.baseUrl, GROQ_DEFAULT_BASE_URL)
  assert.equal(defaults.textModel, GROQ_DEFAULT_TEXT_MODEL)
  assert.equal(defaults.transcribeModel, GROQ_DEFAULT_TRANSCRIBE_MODEL)

  const fromEnv = resolveGroqConfig(
    {},
    {
      HUB_GROQ_API_KEY: '  gsk_env_key  ',
      HUB_GROQ_API_BASE_URL: 'https://groq.example.test/openai/v1///',
      HUB_GROQ_TEXT_MODEL: '  env-text-model  ',
      HUB_GROQ_TRANSCRIBE_MODEL: '  env-transcribe-model  ',
    },
  )
  assert.equal(fromEnv.apiKey, 'gsk_env_key')
  assert.equal(fromEnv.baseUrl, 'https://groq.example.test/openai/v1')
  assert.equal(fromEnv.textModel, 'env-text-model')
  assert.equal(fromEnv.transcribeModel, 'env-transcribe-model')

  const customFetch = async () => new Response('{}')
  const explicit = resolveGroqConfig(
    {
      apiKey: 'gsk_option_key',
      baseUrl: ' https://option.example.test/v1/ ',
      textModel: 'option-text-model',
      transcribeModel: 'option-transcribe-model',
      fetchImpl: customFetch,
    },
    {
      HUB_GROQ_API_KEY: 'gsk_env_key',
      HUB_GROQ_API_BASE_URL: 'https://env.example.test/v1',
      HUB_GROQ_TEXT_MODEL: 'env-text-model',
    },
  )
  assert.equal(explicit.apiKey, 'gsk_option_key')
  assert.equal(explicit.baseUrl, 'https://option.example.test/v1')
  assert.equal(explicit.textModel, 'option-text-model')
  assert.equal(explicit.transcribeModel, 'option-transcribe-model')
  assert.equal(explicit.fetchImpl, customFetch)
})

test('Groq composer routes enforce auth, CSRF, Origin, method, and JSON content type', async () => {
  const context = await setupGroq()
  try {
    const anonymous = createClient(context.server.baseUrl)
    const invalidBodies = {
      '/api/groq/improve': { text: 'Please add tests.' },
      '/api/groq/transcribe': { audio: SAMPLE_AUDIO_BASE64, mimeType: 'audio/webm' },
    }
    for (const [path, body] of Object.entries(invalidBodies)) {
      const response = await anonymous.request(path, { method: 'POST', body })
      assert.equal(response.status, 401, path)
      assert.equal(response.body.error.code, 'authentication_required')
    }

    const missingCsrf = await context.client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'Please add tests.' },
      csrf: false,
    })
    assert.equal(missingCsrf.status, 403)
    assert.equal(missingCsrf.body.error.code, 'csrf_failed')

    const wrongOrigin = await context.client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'Please add tests.' },
      origin: 'https://attacker.example',
    })
    assert.equal(wrongOrigin.status, 403)
    assert.equal(wrongOrigin.body.error.code, 'origin_rejected')

    const wrongMethod = await context.client.request('/api/groq/improve')
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.headers.get('allow'), 'POST')
    assert.equal(wrongMethod.body.error.code, 'method_not_allowed')

    const wrongType = await context.client.request('/api/groq/improve', {
      method: 'POST',
      rawBody: 'text=hello',
      headers: { 'Content-Type': 'text/plain' },
    })
    assert.equal(wrongType.status, 415)
    assert.equal(wrongType.body.error.code, 'unsupported_media_type')

    assert.equal(context.mock.requests.length, 0, 'Rejected requests must not reach Groq')
    assert.equal(context.logs.length, 0)
  } finally {
    await context.close()
  }
})

test('Groq improve validates input, returns only a suggestion, and never creates a task', async () => {
  const context = await setupGroq()
  try {
    const invalidBodies = [
      {},
      { text: '   ' },
      { text: 42 },
      { text: 'x'.repeat(4001) },
      { text: 'Add tests.', extra: true },
    ]
    for (const body of invalidBodies) {
      const response = await context.client.request('/api/groq/improve', {
        method: 'POST',
        body,
      })
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.equal(response.body.error.code, 'validation_failed')
      assert.equal(typeof response.body.error.fields?.text, 'string')
    }
    assert.equal(context.mock.requests.length, 0, 'Invalid requests must not reach Groq')

    const response = await context.client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: '  Please add keyboard shortcuts.  ' },
    })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    assert.deepEqual(response.body, {
      suggestion: 'Please add keyboard shortcuts to the editor.',
    })
    assert.equal(response.text.includes(MOCK_GROQ_KEY), false)

    assert.equal(context.mock.requests.length, 1)
    const request = context.mock.requests[0]
    assert.equal(request.url, '/chat/completions')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.authorization, `Bearer ${MOCK_GROQ_KEY}`)
    assert.match(request.headers['content-type'], /^application\/json/)
    const payload = JSON.parse(request.text)
    assert.equal(payload.model, GROQ_DEFAULT_TEXT_MODEL)
    assert.equal(GROQ_MAX_COMPLETION_TOKENS, 1600)
    assert.equal(payload.max_completion_tokens, GROQ_MAX_COMPLETION_TOKENS)
    assert.equal(payload.max_tokens, undefined)
    assert.equal(payload.stream, false)
    assert.equal(Array.isArray(payload.messages), true)
    assert.equal(payload.messages.length, 2)
    assert.equal(payload.messages[0].role, 'system')
    assert.match(payload.messages[0].content, /Rewrite the user request/)
    assert.match(payload.messages[0].content, /actionable prompt/)
    assert.match(payload.messages[0].content, /Preserve every specific detail/)
    assert.doesNotMatch(payload.messages[0].content, /Only fix grammar/)
    assert.equal(payload.messages[1].role, 'user')
    assert.equal(payload.messages[1].content, 'Please add keyboard shortcuts.')

    const tasks = await context.client.request('/api/tasks')
    assert.deepEqual(tasks.body, { tasks: [] })
    const conversations = await context.client.request('/api/conversations')
    assert.equal(conversations.status, 200)
    assert.deepEqual(conversations.body.conversations, [])
    assert.equal(context.logs.join('').includes(MOCK_GROQ_KEY), false)
  } finally {
    await context.close()
  }
})

test('Groq improve maps upstream errors, timeouts, and rate limits without leaking the key', async () => {
  let mode = 'rate'
  const context = await setupGroq({
    groqImproveTimeoutMs: 40,
    handler: async (_request, res) => {
      if (mode === 'rate') {
        sendMockGroqJson(
          res,
          429,
          { error: { message: 'rate limited' } },
          { 'Retry-After': '7' },
        )
      } else if (mode === 'auth') {
        sendMockGroqJson(res, 401, {
          error: { message: `invalid api key ${MOCK_GROQ_KEY}` },
        })
      } else if (mode === 'forbidden') {
        sendMockGroqJson(res, 403, {
          error: { message: `access denied ${MOCK_GROQ_KEY}` },
        })
      } else if (mode === 'rejected') {
        sendMockGroqJson(res, 400, { error: { message: 'bad request' } })
      } else if (mode === 'too-large') {
        sendMockGroqJson(res, 413, { error: { message: 'too large' } })
      } else if (mode === 'server') {
        sendMockGroqJson(res, 500, { error: { message: 'upstream failed' } })
      } else if (mode === 'empty') {
        sendMockGroqJson(res, 200, { choices: [{ message: { content: '   ' } }] })
      } else if (mode === 'invalid-json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{not json')
      } else if (mode === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 150))
        sendMockGroqJson(res, 200, {
          choices: [{ message: { content: 'Too late.' } }],
        })
      }
    },
  })
  try {
    async function call() {
      const response = await context.client.request('/api/groq/improve', {
        method: 'POST',
        body: { text: 'Please fix this request.' },
      })
      assert.equal(response.text.includes(MOCK_GROQ_KEY), false)
      return response
    }

    let response = await call()
    assert.equal(response.status, 429)
    assert.equal(response.body.error.code, 'groq_rate_limited')
    assert.match(response.body.error.message, /7 seconds/)
    assert.equal(response.headers.get('retry-after'), '7')

    mode = 'auth'
    response = await call()
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_auth_failed')
    assert.match(response.body.error.message, /HUB_GROQ_API_KEY/)
    assert.match(response.body.error.message, /401/)

    mode = 'forbidden'
    response = await call()
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_access_denied')
    assert.match(response.body.error.message, /403/)

    mode = 'rejected'
    response = await call()
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_request_rejected')

    mode = 'too-large'
    response = await call()
    assert.equal(response.status, 413)
    assert.equal(response.body.error.code, 'payload_too_large')

    mode = 'server'
    response = await call()
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_unavailable')

    mode = 'empty'
    response = await call()
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_invalid_response')

    mode = 'invalid-json'
    response = await call()
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_invalid_response')

    mode = 'slow'
    response = await call()
    assert.equal(response.status, 504)
    assert.equal(response.body.error.code, 'groq_timeout')

    const tasks = await context.client.request('/api/tasks')
    assert.deepEqual(tasks.body, { tasks: [] })
    const conversations = await context.client.request('/api/conversations')
    assert.deepEqual(conversations.body.conversations, [])
    assert.equal(context.logs.join('').includes(MOCK_GROQ_KEY), false)
  } finally {
    await context.close()
  }
})

test('Groq routes report unreachable upstreams and missing configuration cleanly', async () => {
  const unreachableMock = await startMockGroqServer()
  const unreachableServer = await startTestServer({
    groqApiKey: MOCK_GROQ_KEY,
    groqBaseUrl: unreachableMock.baseUrl,
    logger: createLogCollector().logger,
  })
  const unreachableClient = createClient(unreachableServer.baseUrl)
  await unreachableClient.login()
  await unreachableMock.close()
  try {
    const response = await unreachableClient.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'Please fix this request.' },
    })
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_unavailable')
    assert.match(response.body.error.message, /Could not reach Groq/)
    assert.equal(response.text.includes(MOCK_GROQ_KEY), false)
  } finally {
    await unreachableServer.close()
  }

  const unconfiguredMock = await startMockGroqServer()
  const unconfiguredServer = await startTestServer({
    groqApiKey: '',
    groqBaseUrl: unconfiguredMock.baseUrl,
    logger: createLogCollector().logger,
  })
  const unconfiguredClient = createClient(unconfiguredServer.baseUrl)
  await unconfiguredClient.login()
  try {
    const improve = await unconfiguredClient.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'Please fix this request.' },
    })
    assert.equal(improve.status, 503)
    assert.equal(improve.body.error.code, 'groq_not_configured')

    const transcribe = await unconfiguredClient.request('/api/groq/transcribe', {
      method: 'POST',
      body: { audio: SAMPLE_AUDIO_BASE64, mimeType: 'audio/webm' },
    })
    assert.equal(transcribe.status, 503)
    assert.equal(transcribe.body.error.code, 'groq_not_configured')
    assert.equal(unconfiguredMock.requests.length, 0)
  } finally {
    await unconfiguredServer.close()
    await unconfiguredMock.close()
  }
})

test('Groq transcribe validates audio limits and sends one multipart request without storing audio', async () => {
  const context = await setupGroq()
  try {
    const oversizedAudio = Buffer.alloc(MAX_AUDIO_BYTES + 1, 7).toString('base64')
    const invalidBodies = [
      [{ audio: SAMPLE_AUDIO_BASE64 }, 422, 'validation_failed'],
      [{ audio: SAMPLE_AUDIO_BASE64, mimeType: 'audio/webm', extra: true }, 422, 'validation_failed'],
      [{ audio: '', mimeType: 'audio/webm' }, 422, 'validation_failed'],
      [{ audio: 'not base64!!!', mimeType: 'audio/webm' }, 422, 'validation_failed'],
      [{ audio: SAMPLE_AUDIO_BASE64, mimeType: 'video/mp4' }, 422, 'validation_failed'],
      [{ audio: oversizedAudio, mimeType: 'audio/webm' }, 413, 'payload_too_large'],
    ]
    for (const [body, status, code] of invalidBodies) {
      const response = await context.client.request('/api/groq/transcribe', {
        method: 'POST',
        body,
      })
      assert.equal(response.status, status, JSON.stringify(body).slice(0, 200))
      assert.equal(response.body.error.code, code)
    }
    assert.equal(context.mock.requests.length, 0, 'Invalid audio must not reach Groq')

    const response = await context.client.request('/api/groq/transcribe', {
      method: 'POST',
      body: { audio: SAMPLE_AUDIO_BASE64, mimeType: 'audio/webm;codecs=opus' },
    })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    assert.deepEqual(response.body, {
      transcript: 'Add keyboard shortcuts to the editor.',
    })
    assert.equal(response.text.includes(MOCK_GROQ_KEY), false)
    assert.equal(response.text.includes(SAMPLE_AUDIO_BASE64), false)

    assert.equal(context.mock.requests.length, 1)
    const request = context.mock.requests[0]
    assert.equal(request.url, '/audio/transcriptions')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.authorization, `Bearer ${MOCK_GROQ_KEY}`)
    assert.match(request.headers['content-type'], /^multipart\/form-data; boundary=/)
    assert.equal(request.text.includes('name="file"'), true)
    assert.equal(request.text.includes('filename="dictation.webm"'), true)
    assert.equal(request.text.includes('Content-Type: audio/webm'), true)
    assert.equal(request.text.includes('name="model"'), true)
    assert.equal(request.text.includes(GROQ_DEFAULT_TRANSCRIBE_MODEL), true)
    assert.equal(request.text.includes('name="response_format"'), true)
    assert.equal(request.body.includes(SAMPLE_AUDIO), true)
    assert.equal(request.text.includes(SAMPLE_AUDIO_BASE64), false)

    assert.equal(context.logs.join('').includes(MOCK_GROQ_KEY), false)
    assert.equal(context.logs.join('').includes(SAMPLE_AUDIO_BASE64), false)
    const tasks = await context.client.request('/api/tasks')
    assert.deepEqual(tasks.body, { tasks: [] })
  } finally {
    await context.close()
  }
})

test('Groq transcribe maps upstream failures and empty speech without modifying drafts or leaking data', async () => {
  let mode = 'rate'
  const context = await setupGroq({
    groqTranscribeTimeoutMs: 40,
    handler: async (_request, res) => {
      if (mode === 'rate') {
        sendMockGroqJson(
          res,
          429,
          { error: { message: 'rate limited' } },
          { 'Retry-After': '9' },
        )
      } else if (mode === 'auth') {
        sendMockGroqJson(res, 401, {
          error: { message: `invalid api key ${MOCK_GROQ_KEY}` },
        })
      } else if (mode === 'too-large') {
        sendMockGroqJson(res, 413, { error: { message: 'too large' } })
      } else if (mode === 'server') {
        sendMockGroqJson(res, 500, { error: { message: 'upstream failed' } })
      } else if (mode === 'empty') {
        sendMockGroqJson(res, 200, { text: '   ' })
      } else if (mode === 'invalid-json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('not json')
      } else if (mode === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 150))
        sendMockGroqJson(res, 200, { text: 'Too late.' })
      }
    },
  })
  try {
    async function call() {
      const response = await context.client.request('/api/groq/transcribe', {
        method: 'POST',
        body: { audio: SAMPLE_AUDIO_BASE64, mimeType: 'audio/webm' },
      })
      assert.equal(response.text.includes(MOCK_GROQ_KEY), false)
      assert.equal(response.text.includes(SAMPLE_AUDIO_BASE64), false)
      return response
    }

    let response = await call()
    assert.equal(response.status, 429)
    assert.equal(response.body.error.code, 'groq_rate_limited')
    assert.match(response.body.error.message, /9 seconds/)
    assert.equal(response.headers.get('retry-after'), '9')

    mode = 'auth'
    response = await call()
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_auth_failed')

    mode = 'too-large'
    response = await call()
    assert.equal(response.status, 413)
    assert.equal(response.body.error.code, 'payload_too_large')

    mode = 'server'
    response = await call()
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_unavailable')

    mode = 'empty'
    response = await call()
    assert.equal(response.status, 422)
    assert.equal(response.body.error.code, 'empty_transcript')

    mode = 'invalid-json'
    response = await call()
    assert.equal(response.status, 502)
    assert.equal(response.body.error.code, 'groq_invalid_response')

    mode = 'slow'
    response = await call()
    assert.equal(response.status, 504)
    assert.equal(response.body.error.code, 'groq_timeout')

    const logs = context.logs.join('')
    assert.equal(logs.includes(MOCK_GROQ_KEY), false)
    assert.equal(logs.includes(SAMPLE_AUDIO_BASE64), false)
    const conversations = await context.client.request('/api/conversations')
    assert.deepEqual(conversations.body.conversations, [])
  } finally {
    await context.close()
  }
})

test('Groq routes enforce a shared per-client rate limit before calling Groq', async () => {
  const context = await setupGroq({
    groqRateLimit: { windowMs: 60_000, max: 2 },
  })
  try {
    const first = await context.client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'First request' },
    })
    assert.equal(first.status, 200)
    const second = await context.client.request('/api/groq/transcribe', {
      method: 'POST',
      body: { audio: SAMPLE_AUDIO_BASE64, mimeType: 'audio/webm' },
    })
    assert.equal(second.status, 200)

    const limited = await context.client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'Third request' },
    })
    assert.equal(limited.status, 429)
    assert.equal(limited.body.error.code, 'rate_limited')
    assert.ok(Number(limited.headers.get('retry-after')) >= 1)
    assert.equal(limited.text.includes(MOCK_GROQ_KEY), false)
    assert.equal(context.mock.requests.length, 2)
  } finally {
    await context.close()
  }
})
