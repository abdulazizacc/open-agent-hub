import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  hashPasswordPbkdf2,
  verifyPasswordPbkdf2,
} from '../server/password-hash.mjs'
import {
  SESSION_COOKIE_NAME,
  assertValidWorkerPasswordHash,
  clearSessionCookie,
  createSessionCredentials,
  hashRateLimitKey,
  hashSessionToken,
  safeEqualText,
  sessionCookie,
} from '../worker/security.mjs'
import {
  createClient,
  VALID_PROJECT,
  VALID_TASK,
} from './helpers.mjs'
import {
  MOCK_GITHUB_CONFIG,
  MOCK_GITHUB_REPOSITORIES,
  MOCK_GITHUB_SECRETS,
  createMockGitHub,
  createTestActionsKeyPair,
  createTestGitHubKeyPair,
  startMockGitHubHttpServer,
} from './github-helpers.mjs'
import {
  removeState,
  startMockModelCatalogServer,
  startWorkerServer,
} from './worker-helpers.mjs'
import {
  MOCK_GROQ_KEY,
  SAMPLE_AUDIO,
  SAMPLE_AUDIO_BASE64,
  sendMockGroqJson,
  startMockGroqServer,
} from './groq-helpers.mjs'

const WORKER_PASSWORD_FIXTURE = 'fixture password that must not appear in a hash'

async function createProject(client, overrides = {}) {
  const response = await client.request('/api/projects', {
    method: 'POST',
    body: { ...VALID_PROJECT, ...overrides },
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body.project
}

async function createTask(client, projectId, prompt = VALID_TASK.prompt) {
  const response = await client.request('/api/tasks', {
    method: 'POST',
    body: { projectId, prompt },
  })
  assert.equal(response.status, 201, JSON.stringify(response.body))
  return response.body.task
}

async function signedInClient(server) {
  const client = createClient(server.baseUrl)
  const response = await client.login(server.password)
  assert.equal(response.status, 200, JSON.stringify(response.body))
  return client
}

test('Worker creates conversation requests atomically and rejects concurrent submissions', async () => {
  const server = await startWorkerServer()
  try {
    const client = await signedInClient(server)
    const project = await createProject(client)
    const created = await client.request('/api/conversations', {
      method: 'POST', body: { projectId: project.id, title: 'Fix the app' },
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const path = `/api/conversations/${created.body.conversation.id}/messages`
    const responses = await Promise.all([
      client.request(path, { method: 'POST', body: { content: 'First change' } }),
      client.request(path, { method: 'POST', body: { content: 'Second change' } }),
    ])
    assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409])
    const detail = await client.request(`/api/conversations/${created.body.conversation.id}`)
    assert.equal(detail.status, 200)
    assert.equal(detail.body.messages.length, 1)
    assert.equal(detail.body.messages[0].task.status, 'queued')
  } finally {
    await server.close()
  }
})

test('Worker removes conversations after active requests are cancelled and keeps tasks detached', async () => {
  const server = await startWorkerServer()
  try {
    const client = await signedInClient(server)
    const project = await createProject(client)
    const created = await client.request('/api/conversations', {
      method: 'POST',
      body: { projectId: project.id, title: 'Remove worker chat' },
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const conversationId = created.body.conversation.id
    const message = await client.request(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: { content: 'Change the header' },
    })
    assert.equal(message.status, 201, JSON.stringify(message.body))
    const taskId = message.body.task.id

    const blocked = await client.request(`/api/conversations/${conversationId}`, {
      method: 'DELETE',
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.error.code, 'conversation_run_in_progress')

    const cancel = await client.request(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: { status: 'cancelled' },
    })
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body))

    const removed = await client.request(`/api/conversations/${conversationId}`, {
      method: 'DELETE',
    })
    assert.equal(removed.status, 200, JSON.stringify(removed.body))
    assert.equal(removed.body.ok, true)

    const missing = await client.request(`/api/conversations/${conversationId}`)
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error.code, 'conversation_not_found')

    const list = await client.request('/api/conversations')
    assert.equal(list.status, 200)
    assert.deepEqual(list.body.conversations, [])

    const task = await client.request(`/api/tasks/${taskId}`)
    assert.equal(task.status, 200)
    assert.equal(task.body.task.prompt, 'Change the header')
    assert.equal(task.body.task.conversationId, null)
  } finally {
    await server.close()
  }
})

test('Worker proxies Groq composer assistance with auth, validation, and safe error mapping', async () => {
  let mode = 'success'
  const mockServer = await startMockGroqServer((request, res) => {
    if (mode === 'rate-limit') {
      sendMockGroqJson(
        res,
        429,
        { error: { message: 'rate limited' } },
        { 'Retry-After': '8' },
      )
      return
    }
    if (mode === 'unauthorized') {
      sendMockGroqJson(res, 401, {
        error: { message: `invalid api key ${MOCK_GROQ_KEY}` },
      })
      return
    }
    if (mode === 'forbidden') {
      sendMockGroqJson(res, 403, {
        error: { message: `access denied ${MOCK_GROQ_KEY}` },
      })
      return
    }
    if (request.url === '/chat/completions') {
      sendMockGroqJson(res, 200, {
        choices: [{ message: { content: 'Please rename the title.' } }],
      })
      return
    }
    if (request.url === '/audio/transcriptions') {
      sendMockGroqJson(res, 200, { text: 'Rename the title.' })
      return
    }
    sendMockGroqJson(res, 404, { error: { message: 'Not found' } })
  })
  let server
  try {
    server = await startWorkerServer({
      vars: {
        HUB_GROQ_API_KEY: MOCK_GROQ_KEY,
        HUB_GROQ_API_BASE_URL: mockServer.baseUrl,
      },
    })
    const anonymous = createClient(server.baseUrl)
    const unauthenticated = await anonymous.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'Rename the title.' },
    })
    assert.equal(unauthenticated.status, 401)
    assert.equal(unauthenticated.body.error.code, 'authentication_required')

    const client = await signedInClient(server)
    const missingCsrf = await client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'Rename the title.' },
      csrf: false,
    })
    assert.equal(missingCsrf.status, 403)
    assert.equal(missingCsrf.body.error.code, 'csrf_failed')

    const wrongOrigin = await client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'Rename the title.' },
      origin: 'https://attacker.example',
    })
    assert.equal(wrongOrigin.status, 403)
    assert.equal(wrongOrigin.body.error.code, 'origin_rejected')

    const tooLong = await client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'x'.repeat(4001) },
    })
    assert.equal(tooLong.status, 422)
    assert.equal(tooLong.body.error.code, 'validation_failed')

    const improve = await client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'rename title' },
    })
    assert.equal(improve.status, 200, JSON.stringify(improve.body))
    assert.deepEqual(improve.body, { suggestion: 'Please rename the title.' })
    assert.equal(improve.text.includes(MOCK_GROQ_KEY), false)

    const badFormat = await client.request('/api/groq/transcribe', {
      method: 'POST',
      body: { audio: SAMPLE_AUDIO_BASE64, mimeType: 'video/mp4' },
    })
    assert.equal(badFormat.status, 422)
    assert.equal(badFormat.body.error.code, 'validation_failed')

    const transcribe = await client.request('/api/groq/transcribe', {
      method: 'POST',
      body: { audio: SAMPLE_AUDIO_BASE64, mimeType: 'audio/webm;codecs=opus' },
    })
    assert.equal(transcribe.status, 200, JSON.stringify(transcribe.body))
    assert.deepEqual(transcribe.body, { transcript: 'Rename the title.' })
    assert.equal(transcribe.text.includes(MOCK_GROQ_KEY), false)

    assert.equal(mockServer.requests.length, 2)
    const improveRequest = mockServer.requests[0]
    assert.equal(improveRequest.url, '/chat/completions')
    assert.equal(improveRequest.headers.authorization, `Bearer ${MOCK_GROQ_KEY}`)
    const improvePayload = JSON.parse(improveRequest.text)
    assert.equal(improvePayload.model, 'openai/gpt-oss-20b')
    assert.match(improvePayload.messages[0].content, /Rewrite the user request/)
    assert.match(improvePayload.messages[0].content, /actionable prompt/)
    assert.doesNotMatch(improvePayload.messages[0].content, /Only fix grammar/)
    assert.equal(improvePayload.messages[1].content, 'rename title')
    assert.equal(improvePayload.max_completion_tokens, 1600)

    const transcribeRequest = mockServer.requests[1]
    assert.equal(transcribeRequest.url, '/audio/transcriptions')
    assert.equal(transcribeRequest.headers.authorization, `Bearer ${MOCK_GROQ_KEY}`)
    assert.match(transcribeRequest.headers['content-type'], /^multipart\/form-data; boundary=/)
    assert.equal(transcribeRequest.text.includes('filename="dictation.webm"'), true)
    assert.equal(transcribeRequest.text.includes('whisper-large-v3-turbo'), true)
    assert.equal(transcribeRequest.body.includes(SAMPLE_AUDIO), true)

    const tasks = await client.request('/api/tasks')
    assert.deepEqual(tasks.body, { tasks: [] })

    mode = 'rate-limit'
    const upstreamLimited = await client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'rename title' },
    })
    assert.equal(upstreamLimited.status, 429)
    assert.equal(upstreamLimited.body.error.code, 'groq_rate_limited')
    assert.equal(upstreamLimited.headers.get('retry-after'), '8')
    assert.equal(upstreamLimited.text.includes(MOCK_GROQ_KEY), false)

    mode = 'unauthorized'
    const upstreamAuth = await client.request('/api/groq/transcribe', {
      method: 'POST',
      body: { audio: SAMPLE_AUDIO_BASE64, mimeType: 'audio/webm' },
    })
    assert.equal(upstreamAuth.status, 502)
    assert.equal(upstreamAuth.body.error.code, 'groq_auth_failed')
    assert.equal(upstreamAuth.text.includes(MOCK_GROQ_KEY), false)

    mode = 'forbidden'
    const upstreamForbidden = await client.request('/api/groq/improve', {
      method: 'POST',
      body: { text: 'rename title' },
    })
    assert.equal(upstreamForbidden.status, 502)
    assert.equal(upstreamForbidden.body.error.code, 'groq_access_denied')
    assert.equal(upstreamForbidden.text.includes(MOCK_GROQ_KEY), false)

    const combinedLogs = server.logs.join('')
    assert.equal(combinedLogs.includes(MOCK_GROQ_KEY), false)
    assert.equal(combinedLogs.includes(SAMPLE_AUDIO_BASE64), false)
  } finally {
    if (server) await server.close()
    await mockServer.close()
  }
})

test('worker-compatible password, session, and cookie helpers preserve security properties', async () => {
  const encoded = await hashPasswordPbkdf2(WORKER_PASSWORD_FIXTURE)
  assert.match(encoded, /^pbkdf2-sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/)
  assert.ok(!encoded.includes(WORKER_PASSWORD_FIXTURE))
  assert.equal(await verifyPasswordPbkdf2(WORKER_PASSWORD_FIXTURE, encoded), true)
  assert.equal(await verifyPasswordPbkdf2('wrong password', encoded), false)

  const second = await hashPasswordPbkdf2(WORKER_PASSWORD_FIXTURE)
  assert.notEqual(second, encoded, 'PBKDF2 hashes must use unique salts')
  assert.throws(() => assertValidWorkerPasswordHash('scrypt$16384$8$1$c2FsdHNhbHQ$aGFzaA'))

  // Regression: npm prints its script banner to stdout before the hash. Piping
  // that output into `wrangler secret put` must not turn a valid hash into a
  // configuration failure, and the hash must still verify.
  const npmWrapped = [
    '> open-agent-hub@0.1.0 hash-password',
    '> node server/hash-password.mjs "fixture"',
    '',
    encoded,
    '',
  ].join('\n')
  assert.doesNotThrow(() => assertValidWorkerPasswordHash(npmWrapped))
  assert.equal(await verifyPasswordPbkdf2(WORKER_PASSWORD_FIXTURE, npmWrapped), true)

  const prefixed = `HUB_PASSWORD_HASH=${encoded}`
  assert.doesNotThrow(() => assertValidWorkerPasswordHash(prefixed))

  assert.throws(
    () => assertValidWorkerPasswordHash(`${encoded}\n${second}`),
    /more than one PBKDF2 hash/,
  )
  assert.throws(() => assertValidWorkerPasswordHash('pbkdf2-sha256$100000$not-hex$also-not-hex'))

  const credentials = await createSessionCredentials()
  assert.equal(credentials.token.length, 64)
  assert.equal(credentials.csrfToken.length, 64)
  assert.equal(await hashSessionToken(credentials.token), credentials.tokenHash)
  assert.equal(safeEqualText(credentials.csrfToken, credentials.csrfToken), true)
  assert.equal(safeEqualText(credentials.csrfToken, `${credentials.csrfToken}x`), false)
  const keyOne = await hashRateLimitKey('login', '203.0.113.10')
  const keyTwo = await hashRateLimitKey('task-create', '203.0.113.10')
  assert.notEqual(keyOne, keyTwo)
  assert.ok(!keyOne.includes('203.0.113.10'), 'Rate-limit keys must not store raw IP addresses')

  const secureCookie = sessionCookie('session-token', 3600, true)
  assert.match(secureCookie, new RegExp(`^${SESSION_COOKIE_NAME}=session-token;`))
  assert.match(secureCookie, /; HttpOnly/)
  assert.match(secureCookie, /; SameSite=Strict/)
  assert.match(secureCookie, /; Path=\//)
  assert.match(secureCookie, /; Max-Age=3600/)
  assert.match(secureCookie, /; Secure$/)
  const localCookie = sessionCookie('session-token', 3600, false)
  assert.ok(!localCookie.includes('; Secure'))
  const cleared = clearSessionCookie(true)
  assert.match(cleared, /Max-Age=0/)
  assert.match(cleared, /HttpOnly/)
  assert.match(cleared, /SameSite=Strict/)
  assert.match(cleared, /; Secure$/)
})

test('Worker serves the SPA and enforces authentication, CSRF, Origin, and cookie protections', async () => {
  const server = await startWorkerServer()
  try {
    const health = await fetch(`${server.baseUrl}/api/health`)
    assert.equal(health.status, 200)
    assert.deepEqual(await health.json(), { status: 'ok' })
    assert.equal(health.headers.get('cache-control'), 'no-store')
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(health.headers.get('x-frame-options'), 'DENY')
    assert.match(health.headers.get('content-security-policy'), /frame-ancestors 'none'/)

    const root = await fetch(`${server.baseUrl}/`)
    assert.equal(root.status, 200)
    assert.match(root.headers.get('content-type'), /text\/html/)
    assert.equal(root.headers.get('x-frame-options'), 'DENY')
    assert.match(root.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.match(await root.text(), /<div id="root">/)

    const deepLink = await fetch(`${server.baseUrl}/tasks/tsk_example`)
    assert.equal(deepLink.status, 200)
    assert.match(await deepLink.text(), /<div id="root">/)

    const assetPath = await fetch(`${server.baseUrl}/assets/missing.js`)
    assert.equal(assetPath.status, 404)

    const traversal = await fetch(`${server.baseUrl}/%2e%2e/package.json`)
    assert.ok([400, 403, 404].includes(traversal.status))
    assert.ok(!(await traversal.text()).includes('"open-agent-hub"'))

    const client = createClient(server.baseUrl)
    const guarded = [
      ['GET', '/api/projects'],
      ['POST', '/api/projects', VALID_PROJECT],
      ['GET', '/api/tasks'],
      ['POST', '/api/tasks', VALID_TASK],
      ['GET', '/api/projects/prj_any'],
      ['GET', '/api/tasks/tsk_any'],
      ['POST', '/api/migration/import', { version: 1, projects: [], tasks: [] }],
      ['POST', '/api/auth/logout'],
      ['GET', '/api/unknown'],
    ]
    for (const [method, path, body] of guarded) {
      const response = await client.request(path, { method, body })
      assert.equal(response.status, 401, `${method} ${path}`)
      assert.equal(response.body.error.code, 'authentication_required')
    }

    const wrongPassword = await client.login('not-the-password')
    assert.equal(wrongPassword.status, 401)
    assert.equal(wrongPassword.body.error.code, 'invalid_credentials')
    assert.equal(client.cookie, '')

    const login = await client.login(server.password)
    assert.equal(login.status, 200)
    assert.equal(login.body.authenticated, true)
    assert.equal(typeof login.body.csrfToken, 'string')
    assert.ok(!login.text.includes(server.password))
    assert.ok(!login.text.includes('pbkdf2-sha256$'))
    assert.equal(login.setCookies.length, 1)
    const setCookie = login.setCookies[0]
    assert.match(setCookie, /^oah_session=/)
    assert.match(setCookie, /; HttpOnly/)
    assert.match(setCookie, /; SameSite=Strict/)
    assert.match(setCookie, /; Path=\//)
    assert.ok(!setCookie.includes('; Secure'), 'Local HTTP should not set Secure')
    assert.ok(!setCookie.includes(server.password))

    const session = await client.request('/api/auth/session')
    assert.equal(session.status, 200)
    assert.equal(session.body.authenticated, true)
    assert.equal(session.body.csrfToken, login.body.csrfToken)

    const missingCsrf = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
      csrf: false,
    })
    assert.equal(missingCsrf.status, 403)
    assert.equal(missingCsrf.body.error.code, 'csrf_failed')

    const wrongCsrf = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
      csrf: false,
      headers: { 'X-CSRF-Token': 'wrong-token' },
    })
    assert.equal(wrongCsrf.status, 403)
    assert.equal(wrongCsrf.body.error.code, 'csrf_failed')

    const wrongOrigin = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
      origin: 'https://attacker.example',
    })
    assert.equal(wrongOrigin.status, 403)
    assert.equal(wrongOrigin.body.error.code, 'origin_rejected')

    const missingOrigin = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
      origin: null,
    })
    assert.equal(missingOrigin.status, 403)
    assert.equal(missingOrigin.body.error.code, 'origin_rejected')

    const created = await client.request('/api/projects', {
      method: 'POST',
      body: VALID_PROJECT,
    })
    assert.equal(created.status, 201)

    const oldCookie = client.cookie
    const logout = await client.request('/api/auth/logout', { method: 'POST' })
    assert.equal(logout.status, 200)
    assert.equal(logout.body.ok, true)
    assert.match(logout.setCookies[0], /Max-Age=0/)
    assert.equal(client.cookie, '')

    const stale = await fetch(`${server.baseUrl}/api/projects`, {
      headers: { Cookie: oldCookie },
    })
    assert.equal(stale.status, 401)
  } finally {
    await server.close()
  }
})

test('Worker validates project and task input and enforces the registered project allowlist', async () => {
  const server = await startWorkerServer()
  try {
    const client = await signedInClient(server)

    const invalidProject = await client.request('/api/projects', {
      method: 'POST',
      body: {
        name: 'x',
        repositoryUrl: 'http://github.com/example/repo',
        defaultBranch: 'bad branch',
        checksCommand: 'x'.repeat(501),
      },
    })
    assert.equal(invalidProject.status, 422)
    assert.equal(invalidProject.body.error.code, 'validation_failed')
    assert.ok(invalidProject.body.error.fields.name)
    assert.ok(invalidProject.body.error.fields.repositoryUrl)
    assert.ok(invalidProject.body.error.fields.defaultBranch)
    assert.ok(invalidProject.body.error.fields.checksCommand)

    const unexpectedField = await client.request('/api/projects', {
      method: 'POST',
      body: { ...VALID_PROJECT, demo: true },
    })
    assert.equal(unexpectedField.status, 422)
    assert.ok(unexpectedField.body.error.fields._form)

    const missingContentType = await client.request('/api/projects', {
      method: 'POST',
      rawBody: JSON.stringify(VALID_PROJECT),
      headers: { 'Content-Type': 'text/plain' },
    })
    assert.equal(missingContentType.status, 415)

    const malformedJson = await client.request('/api/projects', {
      method: 'POST',
      rawBody: '{"name":',
      headers: { 'Content-Type': 'application/json' },
    })
    assert.equal(malformedJson.status, 400)
    assert.equal(malformedJson.body.error.code, 'invalid_json')

    const project = await createProject(client, {
      repositoryUrl: 'https://github.com/Example/Notes-App.git/',
    })
    assert.equal(project.repositoryUrl, 'https://github.com/Example/Notes-App')

    const duplicate = await client.request('/api/projects', {
      method: 'POST',
      body: {
        ...VALID_PROJECT,
        repositoryUrl: 'https://github.com/example/notes-app/',
      },
    })
    assert.equal(duplicate.status, 422)
    assert.match(duplicate.body.error.fields.repositoryUrl, /already registered/i)

    const unknownProjectTask = await client.request('/api/tasks', {
      method: 'POST',
      body: { projectId: 'prj_not_registered', prompt: VALID_TASK.prompt },
    })
    assert.equal(unknownProjectTask.status, 422)
    assert.match(unknownProjectTask.body.error.fields.projectId, /not registered/i)

    const shortPrompt = await client.request('/api/tasks', {
      method: 'POST',
      body: { projectId: project.id, prompt: 'too short' },
    })
    assert.equal(shortPrompt.status, 422)

    const task = await createTask(client, project.id, `  ${VALID_TASK.prompt}  `)
    assert.equal(task.status, 'queued')
    assert.equal(task.prompt, VALID_TASK.prompt)
    assert.equal(task.logs.length, 1)
    assert.match(task.logs[0].message, /Waiting for an execution provider/)

    const secondTask = await createTask(
      client,
      project.id,
      'Refactor the export flow and add regression tests.',
    )

    const tryRunning = await client.request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { status: 'running' },
    })
    assert.equal(tryRunning.status, 422)
    assert.ok(tryRunning.body.error.fields.status)

    const deleteQueued = await client.request(`/api/tasks/${secondTask.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteQueued.status, 200)
    assert.equal(deleteQueued.body.ok, true)
    const deletedQueuedTask = await client.request(`/api/tasks/${secondTask.id}`)
    assert.equal(deletedQueuedTask.status, 404)

    const deleteProjectInUse = await client.request(`/api/projects/${project.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteProjectInUse.status, 409)
    assert.equal(deleteProjectInUse.body.error.code, 'project_in_use')

    const getTask = await client.request(`/api/tasks/${task.id}`)
    assert.equal(getTask.status, 200)
    assert.equal(getTask.body.task.id, task.id)

    const cancel = await client.request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { status: 'cancelled' },
    })
    assert.equal(cancel.status, 200)
    assert.equal(cancel.body.task.status, 'cancelled')
    assert.equal(cancel.body.task.logs.length, 2)
    assert.equal(cancel.body.task.logs[1].level, 'warning')

    const cancelAgain = await client.request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { status: 'cancelled' },
    })
    assert.equal(cancelAgain.status, 409)
    assert.equal(cancelAgain.body.error.code, 'invalid_state')

    const deleteTask = await client.request(`/api/tasks/${task.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteTask.status, 200)
    const deleted = await client.request(`/api/tasks/${task.id}`)
    assert.equal(deleted.status, 404)

    const racingTask = await createTask(
      client,
      project.id,
      'Handle two cancellation requests without duplicating the cancellation log.',
    )
    const [firstCancel, secondCancel] = await Promise.all([
      client.request(`/api/tasks/${racingTask.id}`, {
        method: 'PATCH',
        body: { status: 'cancelled' },
      }),
      client.request(`/api/tasks/${racingTask.id}`, {
        method: 'PATCH',
        body: { status: 'cancelled' },
      }),
    ])
    for (const response of [firstCancel, secondCancel]) {
      assert.ok([200, 409].includes(response.status), `unexpected ${response.status}`)
      if (response.status === 409) {
        assert.equal(response.body.error.code, 'invalid_state')
      } else {
        assert.equal(response.body.task.status, 'cancelled')
      }
    }
    assert.ok(
      [firstCancel, secondCancel].some((response) => response.status === 200),
      'one cancellation request must succeed',
    )
    const racedTask = await client.request(`/api/tasks/${racingTask.id}`)
    assert.equal(racedTask.body.task.status, 'cancelled')
    assert.equal(racedTask.body.task.logs.length, 2)
    assert.equal(
      racedTask.body.task.logs.filter(
        (log) => log.message === 'Task cancelled from the hub.',
      ).length,
      1,
    )
    const deleteRacedTask = await client.request(`/api/tasks/${racingTask.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteRacedTask.status, 200)

    const listTasks = await client.request('/api/tasks')
    assert.equal(listTasks.body.tasks.length, 0)
    const deleteProject = await client.request(`/api/projects/${project.id}`, {
      method: 'DELETE',
    })
    assert.equal(deleteProject.status, 200)
    const projects = await client.request('/api/projects')
    assert.equal(projects.body.projects.length, 0)
  } finally {
    await server.close()
  }
})

test('Worker imports legacy data atomically, skips demo/invalid records, and deduplicates retries', async () => {
  const server = await startWorkerServer()
  try {
    const client = await signedInClient(server)
    const existingProject = await createProject(client, {
      name: 'Existing server project',
      repositoryUrl: 'https://github.com/acme/existing',
    })

    const richTask = {
      id: 'tsk_legacy_rich',
      projectId: 'prj_legacy_alpha',
      prompt: 'Add offline draft autosave with conflict handling.',
      status: 'pr_ready',
      branchName: 'agent/add-offline-draft-autosave-abc123',
      createdAt: '2026-01-02T10:00:00.000Z',
      updatedAt: '2026-01-02T10:05:00.000Z',
      logs: [
        {
          id: 'log_legacy_1',
          at: '2026-01-02T10:00:00.000Z',
          level: 'info',
          message: 'Task queued for Alpha.',
        },
        {
          id: 'log_legacy_2',
          at: '2026-01-02T10:05:00.000Z',
          level: 'success',
          message: 'Checks finished.',
        },
      ],
      tests: [
        {
          id: 'test_legacy_1',
          name: 'autosave suite',
          outcome: 'passed',
          durationMs: 1234,
          details: 'All checks passed',
        },
      ],
      changedFiles: [
        { path: 'src/editor.ts', change: 'modified', additions: 12, deletions: 3 },
      ],
      runUrl: 'https://github.com/acme/alpha/actions/runs/1',
      pullRequest: {
        url: 'https://github.com/acme/alpha/pull/7',
        number: 7,
        title: 'Add offline autosave',
      },
      approvalNote: 'Reviewed in browser before import.',
    }

    const payload = {
      version: 1,
      projects: [
        {
          id: 'prj_legacy_alpha',
          name: 'Alpha',
          repositoryUrl: 'https://github.com/acme/alpha.git/',
          defaultBranch: 'main',
          checksCommand: 'npm test',
          createdAt: '2026-01-01T09:00:00.000Z',
        },
        {
          id: 'prj_bad_name',
          name: 'x',
          repositoryUrl: 'https://github.com/acme/bad',
          defaultBranch: 'main',
          checksCommand: '',
          createdAt: '2026-01-01T09:00:00.000Z',
        },
        {
          id: 'prj_demo',
          name: 'Demo project',
          repositoryUrl: 'https://github.com/acme/demo',
          defaultBranch: 'main',
          checksCommand: '',
          createdAt: '2026-01-01T09:00:00.000Z',
          demo: true,
        },
        {
          id: 'prj_legacy_existing',
          name: 'Local copy of existing project',
          repositoryUrl: 'https://github.com/ACME/existing/',
          defaultBranch: 'main',
          checksCommand: '',
          createdAt: '2026-01-01T09:00:00.000Z',
        },
        {
          id: 'prj_legacy_alpha_dup',
          name: 'Alpha duplicate URL',
          repositoryUrl: 'https://github.com/acme/alpha/',
          defaultBranch: 'main',
          checksCommand: '',
          createdAt: '2026-01-01T09:00:00.000Z',
        },
      ],
      tasks: [
        richTask,
        {
          id: 'tsk_legacy_existing_link',
          projectId: 'prj_legacy_existing',
          prompt: 'Link this task to the project already stored on the server.',
          status: 'queued',
          branchName: 'agent/link-existing-xyz789',
          createdAt: '2026-01-03T08:00:00.000Z',
          updatedAt: '2026-01-03T08:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
        },
        {
          id: 'tsk_legacy_dup_project_link',
          projectId: 'prj_legacy_alpha_dup',
          prompt: 'Reference the duplicate legacy project record by URL mapping.',
          status: 'queued',
          branchName: 'agent/dup-project-link-111111',
          createdAt: '2026-01-03T09:00:00.000Z',
          updatedAt: '2026-01-03T09:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
        },
        {
          id: 'tsk_legacy_orphan',
          projectId: 'prj_missing',
          prompt: 'This task references a project that was never valid.',
          status: 'queued',
          branchName: 'agent/orphan-000000',
          createdAt: '2026-01-03T10:00:00.000Z',
          updatedAt: '2026-01-03T10:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
        },
        {
          id: 'tsk_legacy_demo',
          projectId: 'prj_legacy_alpha',
          prompt: 'Demo task that must never be imported into the real database.',
          status: 'queued',
          branchName: 'agent/demo-000000',
          createdAt: '2026-01-03T11:00:00.000Z',
          updatedAt: '2026-01-03T11:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
          demo: true,
        },
        {
          id: 'tsk_legacy_invalid_prompt',
          projectId: 'prj_legacy_alpha',
          prompt: 'short',
          status: 'queued',
          branchName: 'agent/invalid-000000',
          createdAt: '2026-01-03T12:00:00.000Z',
          updatedAt: '2026-01-03T12:00:00.000Z',
          logs: [],
          tests: [],
          changedFiles: [],
        },
      ],
    }

    const first = await client.request('/api/migration/import', {
      method: 'POST',
      body: payload,
    })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.deepEqual(first.body, {
      projects: { imported: 1, alreadyPresent: 2, invalid: 2 },
      tasks: { imported: 3, alreadyPresent: 0, invalid: 3 },
    })

    const projectsAfterFirst = await client.request('/api/projects')
    assert.equal(projectsAfterFirst.body.projects.length, 2)
    const alpha = projectsAfterFirst.body.projects.find(
      (project) => project.id === 'prj_legacy_alpha',
    )
    assert.ok(alpha)
    assert.equal(alpha.repositoryUrl, 'https://github.com/acme/alpha')

    const tasksAfterFirst = await client.request('/api/tasks')
    assert.equal(tasksAfterFirst.body.tasks.length, 3)
    const importedRich = tasksAfterFirst.body.tasks.find(
      (task) => task.id === 'tsk_legacy_rich',
    )
    assert.ok(importedRich.conversationId)
    const { conversationId: _conversationId, ...importedRichWithoutConversation } = importedRich
    assert.deepEqual(importedRichWithoutConversation, richTask)
    const existingLink = tasksAfterFirst.body.tasks.find(
      (task) => task.id === 'tsk_legacy_existing_link',
    )
    assert.equal(existingLink.projectId, existingProject.id)
    const dupLink = tasksAfterFirst.body.tasks.find(
      (task) => task.id === 'tsk_legacy_dup_project_link',
    )
    assert.equal(dupLink.projectId, 'prj_legacy_alpha')

    const retry = await client.request('/api/migration/import', {
      method: 'POST',
      body: payload,
    })
    assert.equal(retry.status, 200)
    assert.deepEqual(retry.body, {
      projects: { imported: 0, alreadyPresent: 3, invalid: 2 },
      tasks: { imported: 0, alreadyPresent: 3, invalid: 3 },
    })

    const projectsAfterRetry = await client.request('/api/projects')
    const tasksAfterRetry = await client.request('/api/tasks')
    assert.equal(projectsAfterRetry.body.projects.length, 2)
    assert.equal(tasksAfterRetry.body.tasks.length, 3)
  } finally {
    await server.close()
  }
})

test('Worker rate limits repeated login attempts in D1', async () => {
  const server = await startWorkerServer()
  try {
    const client = createClient(server.baseUrl)
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      const response = await client.login(`wrong-password-${attempt}`)
      assert.equal(response.status, 401, `attempt ${attempt}`)
    }
    const blocked = await client.login(server.password)
    assert.equal(blocked.status, 429)
    assert.equal(blocked.body.error.code, 'rate_limited')
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1)
    assert.equal(client.cookie, '')
  } finally {
    await server.close()
  }
})

test('Worker persists D1 data and hashed sessions across restarts', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'oah-worker-persist-'))
  let first
  let second
  try {
    first = await startWorkerServer({ persistTo: stateDir, migrate: true })
    const client = await signedInClient(first)
    const project = await createProject(client)
    const task = await createTask(client, project.id)
    const savedCookie = client.cookie
    const savedCsrf = client.csrfToken
    await first.close()
    first = null

    second = await startWorkerServer({ persistTo: stateDir, migrate: false })
    const restarted = createClient(second.baseUrl)
    restarted.cookie = savedCookie
    restarted.csrfToken = savedCsrf

    const projects = await restarted.request('/api/projects')
    assert.equal(projects.status, 200)
    assert.equal(projects.body.projects.length, 1)
    assert.equal(projects.body.projects[0].id, project.id)

    const tasks = await restarted.request('/api/tasks')
    assert.equal(tasks.status, 200)
    assert.equal(tasks.body.tasks.length, 1)
    assert.equal(tasks.body.tasks[0].id, task.id)

    const cancel = await restarted.request(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { status: 'cancelled' },
    })
    assert.equal(cancel.status, 200)
    assert.equal(cancel.body.task.status, 'cancelled')
    assert.equal(cancel.body.task.logs.length, 2)
  } finally {
    if (first) await first.close()
    if (second) await second.close()
    await removeState(stateDir)
  }
})

test('Worker protects execution routes behind session auth and reports missing configuration', async () => {
  // Ignore any local .dev.vars callback secret so this test always represents
  // an unconfigured deployment.
  const server = await startWorkerServer({
    vars: { HUB_EXECUTION_CALLBACK_SECRET: '' },
  })
  try {
    const anonymous = createClient(server.baseUrl)
    for (const [method, path, body] of [
      ['GET', '/api/execution/config'],
      ['GET', '/api/execution/runs/run_any'],
      ['GET', '/api/tasks/tsk_any/run'],
      ['POST', '/api/tasks/tsk_any/runs'],
    ]) {
      const response = await anonymous.request(path, { method, body })
      assert.equal(response.status, 401, `${method} ${path}`)
      assert.equal(response.body.error.code, 'authentication_required')
    }

    const client = await signedInClient(server)
    const project = await createProject(client)
    const task = await createTask(client, project.id)

    const config = await client.request('/api/execution/config')
    assert.equal(config.status, 200)
    assert.deepEqual(config.body, { configured: false })

    const start = await client.request(`/api/tasks/${task.id}/runs`, {
      method: 'POST',
    })
    assert.equal(start.status, 503)
    assert.equal(start.body.error.code, 'execution_not_configured')

    const callback = await client.request('/api/execution/callback', {
      method: 'POST',
      body: {
        taskId: task.id,
        runId: 'run_any',
        status: 'completed',
        nonce: 'nonce-worker-unconfigured',
      },
      csrf: false,
      headers: { 'x-execution-callback-secret': 'any-secret' },
    })
    assert.equal(callback.status, 503)
    assert.equal(callback.body.error.code, 'execution_not_configured')

    const taskAfter = await client.request(`/api/tasks/${task.id}`)
    assert.equal(taskAfter.status, 200)
    assert.equal(taskAfter.body.task.status, 'queued')
  } finally {
    await server.close()
  }
})

test('Worker reports GitHub as unconfigured when App settings are absent', async () => {
  const server = await startWorkerServer()
  try {
    const client = await signedInClient(server)
    const status = await client.request('/api/github/status')
    assert.equal(status.status, 200)
    assert.deepEqual(status.body, { configured: false, connected: false })

    const start = await client.request('/api/github/connect/start', {
      method: 'POST',
    })
    assert.equal(start.status, 503)
    assert.equal(start.body.error.code, 'github_not_configured')
  } finally {
    await server.close()
  }
})

test('Worker connects GitHub, lists repositories, adds selected projects, and stores no credentials', async () => {
  const keyPair = createTestGitHubKeyPair('pkcs8')
  const mock = createMockGitHub({ publicKey: keyPair.publicKey })
  const mockServer = await startMockGitHubHttpServer(mock)
  let server
  try {
    server = await startWorkerServer({
      vars: {
        HUB_GITHUB_APP_ID: MOCK_GITHUB_CONFIG.appId,
        HUB_GITHUB_CLIENT_ID: MOCK_GITHUB_CONFIG.clientId,
        HUB_GITHUB_CLIENT_SECRET: MOCK_GITHUB_CONFIG.clientSecret,
        HUB_GITHUB_APP_SLUG: MOCK_GITHUB_CONFIG.slug,
        HUB_GITHUB_APP_PRIVATE_KEY: keyPair.privateKeyPem.replace(/\r?\n/g, '\\n'),
        HUB_GITHUB_API_BASE_URL: mockServer.baseUrl,
        HUB_GITHUB_WEB_BASE_URL: mockServer.baseUrl,
      },
    })
    const client = await signedInClient(server)

    const before = await client.request('/api/github/status')
    assert.equal(before.status, 200)
    assert.deepEqual(before.body, { configured: true, connected: false })

    const start = await client.request('/api/github/connect/start', {
      method: 'POST',
    })
    assert.equal(start.status, 200)
    const installUrl = new URL(start.body.installUrl)
    assert.equal(installUrl.origin, mockServer.baseUrl)
    assert.equal(
      installUrl.pathname,
      `/apps/${MOCK_GITHUB_CONFIG.slug}/installations/new`,
    )
    const installState = installUrl.searchParams.get('state')
    assert.ok(installState)

    const install = await client.request('/api/github/connect/install', {
      method: 'POST',
      body: { installationId: '4242', state: installState },
    })
    assert.equal(install.status, 200, JSON.stringify(install.body))
    const authorizeUrl = new URL(install.body.authorizeUrl)
    assert.equal(authorizeUrl.origin, mockServer.baseUrl)
    assert.equal(authorizeUrl.pathname, '/login/oauth/authorize')
    assert.equal(
      authorizeUrl.searchParams.get('redirect_uri'),
      `${server.baseUrl}/github/callback`,
    )
    assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256')
    const oauthState = authorizeUrl.searchParams.get('state')
    const challenge = authorizeUrl.searchParams.get('code_challenge')
    assert.ok(oauthState && challenge)

    const complete = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: { code: mock.state.oauthCode, state: oauthState },
    })
    assert.equal(complete.status, 200, JSON.stringify(complete.body))
    assert.equal(complete.body.connection.accountLogin, 'octocat')
    assert.equal(complete.body.connection.accountType, 'User')

    const exchange = mock.state.calls.tokenExchange[0]
    assert.equal(
      createHash('sha256').update(exchange.codeVerifier).digest('base64url'),
      challenge,
    )
    assert.equal(mock.state.calls.accessTokens.length, 0)
    assert.equal(mock.state.calls.revocations.length, 1)

    const repositories = await client.request('/api/github/repositories')
    assert.equal(repositories.status, 200, JSON.stringify(repositories.body))
    assert.equal(mock.state.calls.accessTokens.length, 1)
    assert.equal(mock.state.calls.accessTokens[0].installationId, '4242')
    assert.equal(mock.state.calls.accessTokens[0].decoded.header.alg, 'RS256')
    assert.equal(
      mock.state.calls.accessTokens[0].decoded.payload.iss,
      MOCK_GITHUB_CONFIG.appId,
    )
    assert.deepEqual(
      repositories.body.repositories.map((repository) => ({
        id: repository.id,
        fullName: repository.fullName,
        owner: repository.owner,
        visibility: repository.visibility,
        defaultBranch: repository.defaultBranch,
        registered: repository.registered,
      })),
      MOCK_GITHUB_REPOSITORIES.map((repository) => ({
        id: repository.id,
        fullName: repository.full_name,
        owner: repository.owner.login,
        visibility: repository.visibility,
        defaultBranch: repository.default_branch,
        registered: false,
      })),
    )
    assert.equal(
      JSON.stringify(repositories.body).includes(MOCK_GITHUB_SECRETS.installationToken),
      false,
    )
    assert.equal(
      JSON.stringify(repositories.body).includes(mock.state.lastJwt),
      false,
    )

    const add = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [102] },
    })
    assert.equal(add.status, 201, JSON.stringify(add.body))
    assert.equal(add.body.projects.length, 1)
    assert.equal(add.body.projects[0].name, 'private-notes')
    assert.equal(
      add.body.projects[0].repositoryUrl,
      'https://github.com/octocat/private-notes',
    )
    assert.equal(add.body.projects[0].defaultBranch, 'develop')

    const duplicate = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [102] },
    })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.error.code, 'project_already_registered')

    const repositoriesAfter = await client.request('/api/github/repositories')
    assert.equal(repositoriesAfter.status, 200)
    assert.equal(
      repositoriesAfter.body.repositories.find((repository) => repository.id === 102)
        .registered,
      true,
    )

    const disconnect = await client.request('/api/github/disconnect', {
      method: 'POST',
    })
    assert.equal(disconnect.status, 200)
    assert.deepEqual(disconnect.body, { ok: true, connected: false })
    const after = await client.request('/api/github/status')
    assert.deepEqual(after.body, { configured: true, connected: false })
    const projects = await client.request('/api/projects')
    assert.equal(projects.status, 200)
    assert.equal(projects.body.projects.length, 1)
    const listAfter = await client.request('/api/github/repositories')
    assert.equal(listAfter.status, 409)
    assert.equal(listAfter.body.error.code, 'github_not_connected')

    const combinedLogs = server.logs.join('')
    for (const secret of [
      MOCK_GITHUB_CONFIG.clientSecret,
      MOCK_GITHUB_SECRETS.userToken,
      MOCK_GITHUB_SECRETS.installationToken,
    ]) {
      assert.equal(combinedLogs.includes(secret), false)
    }
  } finally {
    if (server) await server.close()
    await mockServer.close()
  }
})

test('Worker dispatches a GitHub Actions run, applies an authenticated callback, and rejects replays', async () => {
  const keyPair = createTestGitHubKeyPair('pkcs8')
  const actionsKey = createTestActionsKeyPair()
  const mock = createMockGitHub({ publicKey: keyPair.publicKey, actionsKey })
  mock.state.appInstallations = [mock.state.installation]
  const mockServer = await startMockGitHubHttpServer(mock)
  const modelCatalogServer = await startMockModelCatalogServer()
  const callbackSecret = 'worker-test-execution-callback-secret'
  const runnerSecret = 'worker-test-execution-runner-secret'
  const providerKey = 'sk-or-v1-worker-dispatch-secret-key-123456'
  const modelId = 'openrouter/deepseek/deepseek-v4.1-flash'
  const secondModelId = 'openrouter/z-ai/glm-5.3:free'
  let server
  try {
    server = await startWorkerServer({
      vars: {
        HUB_GITHUB_APP_ID: MOCK_GITHUB_CONFIG.appId,
        HUB_GITHUB_CLIENT_ID: MOCK_GITHUB_CONFIG.clientId,
        HUB_GITHUB_CLIENT_SECRET: MOCK_GITHUB_CONFIG.clientSecret,
        HUB_GITHUB_APP_SLUG: MOCK_GITHUB_CONFIG.slug,
        HUB_GITHUB_APP_PRIVATE_KEY: keyPair.privateKeyPem.replace(/\r?\n/g, '\\n'),
        HUB_GITHUB_API_BASE_URL: mockServer.baseUrl,
        HUB_GITHUB_WEB_BASE_URL: mockServer.baseUrl,
        HUB_MODEL_API_BASE_URL: modelCatalogServer.baseUrl,
        HUB_EXECUTION_CALLBACK_SECRET: callbackSecret,
        HUB_EXECUTION_RUNNER_SECRET: runnerSecret,
      },
    })
    const client = await signedInClient(server)

    const start = await client.request('/api/github/connect/start', { method: 'POST' })
    assert.equal(start.status, 200, JSON.stringify(start.body))
    const oauthState = new URL(start.body.authorizeUrl).searchParams.get('state')
    assert.ok(oauthState)
    const complete = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: { code: mock.state.oauthCode, state: oauthState },
    })
    assert.equal(complete.status, 200, JSON.stringify(complete.body))

    const added = await client.request('/api/github/projects', {
      method: 'POST',
      body: { repositoryIds: [102] },
    })
    assert.equal(added.status, 201, JSON.stringify(added.body))
    const project = added.body.projects[0]
    const credential = await client.request('/api/github/model-pool/credentials', {
      method: 'POST',
      body: { provider: 'openrouter', apiKey: providerKey },
    })
    assert.equal(credential.status, 200, JSON.stringify(credential.body))
    assert.equal(credential.body.stored, true)
    assert.equal(credential.body.credential.validationStatus, 'valid')
    assert.equal(credential.body.discoveredCount, 0)
    const savedModel = await client.request('/api/github/model-pool/models', {
      method: 'POST',
      body: {
        provider: 'openrouter',
        modelId,
        displayName: 'DeepSeek Flash',
        credentialId: credential.body.credential.id,
        priority: 10,
        tags: ['coding'],
      },
    })
    assert.equal(savedModel.status, 201, JSON.stringify(savedModel.body))
    const savedSecondModel = await client.request('/api/github/model-pool/models', {
      method: 'POST',
      body: {
        provider: 'openrouter',
        modelId: secondModelId,
        displayName: 'GLM Coding',
        credentialId: credential.body.credential.id,
        priority: 20,
        tags: ['coding'],
      },
    })
    assert.equal(savedSecondModel.status, 201, JSON.stringify(savedSecondModel.body))
    const task = await createTask(client, project.id, 'Add a regression test.')

    const config = await client.request('/api/execution/config')
    assert.equal(config.status, 200)
    assert.deepEqual(config.body, { configured: true })

    const startRun = await client.request(`/api/tasks/${task.id}/runs`, { method: 'POST' })
    assert.equal(startRun.status, 200, JSON.stringify(startRun.body))
    const run = startRun.body.run
    assert.ok(run.id.startsWith('run_'))
    assert.equal(run.status, 'running')
    assert.equal(startRun.body.task.status, 'running')
    assert.equal(
      startRun.body.task.runUrl,
      'https://github.com/abdulazizacc/open-agent-hub/actions/runs/9001',
    )
    assert.equal(startRun.body.task.modelRouting.selectedModel, null)
    assert.deepEqual(
      startRun.body.task.modelRouting.attempts.map((attempt) => attempt.outcome),
      ['planned', 'planned'],
    )

    assert.equal(mock.state.calls.dispatchWorkflow.length, 1)
    const dispatched = mock.state.calls.dispatchWorkflow[0]
    assert.equal(dispatched.owner, 'abdulazizacc')
    assert.equal(dispatched.repo, 'open-agent-hub')
    assert.equal(dispatched.workflowId, '42')
    assert.equal(dispatched.ref, 'master')
    assert.deepEqual(dispatched.inputs, {
      task_id: task.id,
      run_id: run.id,
      target_repository: 'octocat/private-notes',
    })
    const runnerRequest = { taskId: task.id, runId: run.id, targetRepository: 'octocat/private-notes' }
    const deniedContext = await client.request('/api/execution/runner/context', {
      method: 'POST', body: runnerRequest, csrf: false,
      headers: { 'x-execution-runner-secret': 'wrong' },
    })
    assert.equal(deniedContext.status, 401)
    const context = await client.request('/api/execution/runner/context', {
      method: 'POST', body: runnerRequest, csrf: false,
      headers: { 'x-execution-runner-secret': runnerSecret },
    })
    assert.equal(context.status, 200, JSON.stringify(context.body))
    assert.equal(context.body.prompt, task.prompt)
    const alteredTarget = await client.request('/api/execution/runner/context', {
      method: 'POST', body: { ...runnerRequest, targetRepository: 'attacker/repo' }, csrf: false,
      headers: { 'x-execution-runner-secret': runnerSecret },
    })
    assert.equal(alteredTarget.status, 403)
    assert.equal(alteredTarget.body.error.code, 'target_repository_not_allowed')
    const plan = context.body.modelPlan
    assert.deepEqual(plan, {
      attempts: [
        {
          modelId,
          provider: 'openrouter',
          slot: 1,
          displayName: 'DeepSeek Flash',
          reason: 'capability:coding',
        },
        {
          modelId: secondModelId,
          provider: 'openrouter',
          slot: 1,
          displayName: 'GLM Coding',
          reason: 'capability:coding',
        },
      ],
      maxAttempts: 2,
      timeoutSeconds: 1800,
    })

    const deniedNext = await client.request('/api/execution/runner/next-attempt', {
      method: 'POST',
      body: {
        ...runnerRequest,
        attemptedCount: 1,
        attempt: {
          modelId,
          provider: 'openrouter',
          slot: 1,
          outcome: 'failed',
          reason: 'rate_limit',
        },
      },
      csrf: false,
      headers: { 'x-execution-runner-secret': 'wrong' },
    })
    assert.equal(deniedNext.status, 401)
    const nextAttempt = await client.request('/api/execution/runner/next-attempt', {
      method: 'POST',
      body: {
        ...runnerRequest,
        attemptedCount: 1,
        attempt: {
          modelId,
          provider: 'openrouter',
          slot: 1,
          outcome: 'failed',
          reason: 'rate_limit',
        },
      },
      csrf: false,
      headers: { 'x-execution-runner-secret': runnerSecret },
    })
    assert.equal(nextAttempt.status, 200, JSON.stringify(nextAttempt.body))
    assert.equal(nextAttempt.body.done, false)
    assert.equal(nextAttempt.body.attemptsUsed, 1)
    assert.equal(nextAttempt.body.maxAttempts, 2)
    assert.equal(nextAttempt.body.attempt.modelId, secondModelId)
    assert.equal(nextAttempt.body.attempt.provider, 'openrouter')
    assert.equal(nextAttempt.body.attempt.slot, 1)
    // Blank checks commands are omitted so GitHub accepts the dispatch.
    assert.equal('checks_command' in dispatched.inputs, false)
    assert.equal(JSON.stringify(startRun.body).includes(providerKey), false)
    assert.equal(JSON.stringify(dispatched.inputs).includes(providerKey), false)
    assert.equal(JSON.stringify(startRun.body).includes(callbackSecret), false)
    assert.equal(
      JSON.stringify(startRun.body).includes(MOCK_GITHUB_SECRETS.installationToken),
      false,
    )

    const callbackBody = {
      taskId: task.id,
      runId: run.id,
      status: 'completed',
      nonce: 'worker-nonce-1',
      logs: [
        {
          id: 'log_w1',
          at: '2026-01-01T00:01:00.000Z',
          level: 'success',
          message: 'Workflow completed.',
        },
      ],
      tests: [{ id: 'tst_w1', name: 'checks', outcome: 'passed', durationMs: 12 }],
      changedFiles: [{ path: 'src/app.ts', change: 'modified', additions: 2, deletions: 1 }],
      pullRequest: {
        url: 'https://github.com/octocat/private-notes/pull/3',
        number: 3,
        title: 'Add regression test',
      },
      modelRouting: {
        selectedModel: secondModelId,
        attempts: [
          {
            modelId,
            provider: 'openrouter',
            outcome: 'failed',
            reason: 'rate_limit',
          },
          {
            modelId: secondModelId,
            provider: 'openrouter',
            outcome: 'succeeded',
            reason: 'completed',
          },
        ],
      },
    }
    const callback = await client.request('/api/execution/callback', {
      method: 'POST',
      body: callbackBody,
      csrf: false,
      headers: { 'x-execution-callback-secret': callbackSecret },
    })
    assert.equal(callback.status, 200, JSON.stringify(callback.body))
    assert.equal(callback.body.task.status, 'completed')
    assert.equal(callback.body.task.logs.length, 1)
    assert.equal(callback.body.task.tests.length, 1)
    assert.equal(callback.body.task.changedFiles.length, 1)
    assert.equal(callback.body.task.pullRequest.number, 3)
    assert.equal(callback.body.task.modelRouting.selectedModel, secondModelId)
    assert.equal(callback.body.task.modelRouting.attempts.length, 2)
    assert.equal(callback.body.task.modelRouting.attempts[0].reason, 'rate_limit')
    assert.equal(
      callback.body.task.runUrl,
      'https://github.com/abdulazizacc/open-agent-hub/actions/runs/9001',
    )

    const details = await client.request(`/api/execution/runs/${run.id}`)
    assert.equal(details.status, 200)
    assert.equal(details.body.run.status, 'completed')
    assert.equal(
      details.body.run.runUrl,
      'https://github.com/abdulazizacc/open-agent-hub/actions/runs/9001',
    )
    assert.equal(details.body.run.modelRouting.selectedModel, secondModelId)
    assert.equal(details.body.run.modelRouting.attempts.length, 2)
    assert.equal(details.body.run.modelRouting.attempts[0].reason, 'rate_limit')

    const replay = await client.request('/api/execution/callback', {
      method: 'POST',
      body: callbackBody,
      csrf: false,
      headers: { 'x-execution-callback-secret': callbackSecret },
    })
    assert.equal(replay.status, 409)
    assert.equal(replay.body.error.code, 'callback_replay')
    assert.equal(server.logs.join('').includes(callbackSecret), false)
  } finally {
    if (server) await server.close()
    await mockServer.close()
    await modelCatalogServer.close()
  }
})

test('Worker resumes GitHub OAuth directly when one active installation exists', async () => {
  const keyPair = createTestGitHubKeyPair('pkcs8')
  const mock = createMockGitHub({ publicKey: keyPair.publicKey })
  mock.state.appInstallations = [mock.state.installation]
  const mockServer = await startMockGitHubHttpServer(mock)
  let server
  try {
    server = await startWorkerServer({
      vars: {
        HUB_GITHUB_APP_ID: MOCK_GITHUB_CONFIG.appId,
        HUB_GITHUB_CLIENT_ID: MOCK_GITHUB_CONFIG.clientId,
        HUB_GITHUB_CLIENT_SECRET: MOCK_GITHUB_CONFIG.clientSecret,
        HUB_GITHUB_APP_SLUG: MOCK_GITHUB_CONFIG.slug,
        HUB_GITHUB_APP_PRIVATE_KEY: keyPair.privateKeyPem.replace(/\r?\n/g, '\\n'),
        HUB_GITHUB_API_BASE_URL: mockServer.baseUrl,
        HUB_GITHUB_WEB_BASE_URL: mockServer.baseUrl,
      },
    })
    const client = await signedInClient(server)

    const start = await client.request('/api/github/connect/start', {
      method: 'POST',
    })
    assert.equal(start.status, 200, JSON.stringify(start.body))
    assert.equal('installUrl' in start.body, false)
    assert.equal(typeof start.body.authorizeUrl, 'string')

    const authorizeUrl = new URL(start.body.authorizeUrl)
    assert.equal(authorizeUrl.origin, mockServer.baseUrl)
    assert.equal(authorizeUrl.pathname, '/login/oauth/authorize')
    assert.equal(
      authorizeUrl.searchParams.get('redirect_uri'),
      `${server.baseUrl}/github/callback`,
    )
    assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256')
    const oauthState = authorizeUrl.searchParams.get('state')
    const challenge = authorizeUrl.searchParams.get('code_challenge')
    assert.ok(oauthState && challenge)

    assert.equal(mock.state.calls.listInstallations.length, 1)
    assert.equal(mock.state.calls.listInstallations[0].decoded.header.alg, 'RS256')
    assert.equal(
      mock.state.calls.listInstallations[0].decoded.payload.iss,
      MOCK_GITHUB_CONFIG.appId,
    )
    assert.equal(JSON.stringify(start.body).includes(mock.state.lastJwt), false)

    const complete = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: { code: mock.state.oauthCode, state: oauthState },
    })
    assert.equal(complete.status, 200, JSON.stringify(complete.body))
    assert.equal(complete.body.connection.accountLogin, 'octocat')
    assert.equal(complete.body.connection.accountType, 'User')

    const exchange = mock.state.calls.tokenExchange[0]
    assert.equal(
      createHash('sha256').update(exchange.codeVerifier).digest('base64url'),
      challenge,
    )
    assert.equal(mock.state.calls.userInstallations.length, 1)
    assert.equal(mock.state.calls.revocations.length, 1)
    assert.equal(mock.state.calls.revocations[0].revokedToken, MOCK_GITHUB_SECRETS.userToken)

    const status = await client.request('/api/github/status')
    assert.equal(status.status, 200)
    assert.equal(status.body.configured, true)
    assert.equal(status.body.connected, true)
    assert.equal(status.body.connection.accountLogin, 'octocat')

    for (const secret of [
      MOCK_GITHUB_CONFIG.clientSecret,
      MOCK_GITHUB_SECRETS.userToken,
      MOCK_GITHUB_SECRETS.installationToken,
    ]) {
      assert.equal(JSON.stringify(start.body).includes(secret), false)
      assert.equal(JSON.stringify(complete.body).includes(secret), false)
      assert.equal(server.logs.join('').includes(secret), false)
    }
  } finally {
    if (server) await server.close()
    await mockServer.close()
  }
})

test('Worker saves a sealed model key to GitHub Actions without storing or returning it', async () => {
  const keyPair = createTestGitHubKeyPair('pkcs8')
  const actionsKey = createTestActionsKeyPair()
  const mock = createMockGitHub({
    publicKey: keyPair.publicKey,
    actionsKey,
  })
  const mockServer = await startMockGitHubHttpServer(mock)
  const modelKey = 'sk-or-v1-worker-model-key-secret-12345'
  const modelId = 'openrouter/deepseek/deepseek-v4.1-flash'
  const saveBody = {
    provider: 'openrouter',
    model: modelId,
    apiKey: modelKey,
  }
  let server
  try {
    server = await startWorkerServer({
      vars: {
        HUB_GITHUB_APP_ID: MOCK_GITHUB_CONFIG.appId,
        HUB_GITHUB_CLIENT_ID: MOCK_GITHUB_CONFIG.clientId,
        HUB_GITHUB_CLIENT_SECRET: MOCK_GITHUB_CONFIG.clientSecret,
        HUB_GITHUB_APP_SLUG: MOCK_GITHUB_CONFIG.slug,
        HUB_GITHUB_APP_PRIVATE_KEY: keyPair.privateKeyPem.replace(/\r?\n/g, '\\n'),
        HUB_GITHUB_API_BASE_URL: mockServer.baseUrl,
        HUB_GITHUB_WEB_BASE_URL: mockServer.baseUrl,
      },
    })

    const anonymous = createClient(server.baseUrl)
    assert.equal((await anonymous.request('/api/github/model-key')).status, 401)
    assert.equal(
      (
        await anonymous.request('/api/github/model-key', {
          method: 'POST',
          body: saveBody,
        })
      ).status,
      401,
    )

    const client = await signedInClient(server)
    const start = await client.request('/api/github/connect/start', { method: 'POST' })
    assert.equal(start.status, 200, JSON.stringify(start.body))
    const installState = new URL(start.body.installUrl).searchParams.get('state')
    assert.ok(installState)
    const install = await client.request('/api/github/connect/install', {
      method: 'POST',
      body: { installationId: '4242', state: installState },
    })
    assert.equal(install.status, 200, JSON.stringify(install.body))
    const oauthState = new URL(install.body.authorizeUrl).searchParams.get('state')
    const complete = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: { code: mock.state.oauthCode, state: oauthState },
    })
    assert.equal(complete.status, 200, JSON.stringify(complete.body))
    mock.state.appInstallations = [mock.state.installation]

    const project = await createProject(client, {
      name: 'Worker notes',
      repositoryUrl: 'https://github.com/octocat/hello-world',
      defaultBranch: 'main',
      checksCommand: '',
    })

    const before = await client.request('/api/github/model-key')
    assert.equal(before.status, 200, JSON.stringify(before.body))
    assert.equal(before.body.modelSecretName, 'OPEN_AGENT_HUB_MODEL_CONFIG')
    assert.equal(before.body.current, null)
    assert.equal(before.body.providers.length, 5)
    assert.ok(before.body.providers.some((provider) => provider.id === 'opencode'))
    for (const provider of before.body.providers) {
      assert.equal('freeModels' in provider, false)
      assert.equal('defaultModel' in provider, false)
      assert.ok(provider.modelPrefixes.length > 0)
    }
    assert.equal(before.body.projects.length, 1)
    assert.equal(before.body.projects[0].projectId, project.id)
    assert.equal(before.body.projects[0].configured, undefined)
    assert.equal(before.body.projects[0].providers.length, 5)
    for (const provider of before.body.projects[0].providers) {
      assert.equal(provider.configured, false)
    }

    const missingCsrf = await client.request('/api/github/model-key', {
      method: 'POST',
      body: saveBody,
      csrf: false,
    })
    assert.equal(missingCsrf.status, 403)
    assert.equal(missingCsrf.body.error.code, 'csrf_failed')

    const saved = await client.request('/api/github/model-key', {
      method: 'POST',
      body: saveBody,
    })
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    assert.equal(saved.body.secretName, 'OPEN_AGENT_HUB_OPENROUTER_API_KEY')
    assert.equal(saved.body.modelSecretName, 'OPEN_AGENT_HUB_MODEL_CONFIG')
    assert.equal(saved.body.model, modelId)
    assert.equal(saved.body.keySavedRequested, true)
    assert.equal(saved.body.config.provider, 'openrouter')
    assert.equal(saved.body.config.model, modelId)
    assert.equal(saved.body.results.length, 1)
    assert.equal(saved.body.results[0].ok, true)
    assert.equal(saved.body.results[0].keySaved, true)
    assert.equal(saved.body.results[0].projectId, project.id)
    assert.equal(JSON.stringify(saved.body).includes(modelKey), false)
    assert.equal(JSON.stringify(saved.body).includes(actionsKey.publicKeyBase64), false)

    assert.equal(mock.state.calls.actionsSecretPut.length, 2)
    const put = mock.state.calls.actionsSecretPut[0]
    assert.equal(put.owner, 'abdulazizacc')
    assert.equal(put.repo, 'open-agent-hub')
    assert.equal(put.secretName, 'OPEN_AGENT_HUB_OPENROUTER_API_KEY')
    assert.equal(put.auth, `Bearer ${MOCK_GITHUB_SECRETS.installationToken}`)
    assert.equal(put.payload.key_id, actionsKey.keyId)
    assert.equal(actionsKey.decrypt(put.payload.encrypted_value), modelKey)
    assert.equal(put.payload.encrypted_value.includes(modelKey), false)
    const configPut = mock.state.calls.actionsSecretPut[1]
    assert.equal(configPut.secretName, 'OPEN_AGENT_HUB_MODEL_CONFIG')
    assert.equal(actionsKey.decrypt(configPut.payload.encrypted_value), modelId)

    const after = await client.request('/api/github/model-key')
    assert.equal(after.status, 200)
    assert.equal(after.body.current.provider, 'openrouter')
    assert.equal(after.body.current.model, modelId)
    assert.equal(after.body.projects[0].configured, undefined)
    assert.equal(
      after.body.projects[0].providers.find((provider) => provider.id === 'openrouter')
        .configured,
      true,
    )
    assert.equal(
      after.body.projects[0].providers.find((provider) => provider.id === 'gemini')
        .configured,
      false,
    )
    assert.equal(JSON.stringify(after.body).includes(modelKey), false)

    const combinedLogs = server.logs.join('')
    for (const secret of [
      modelKey,
      MOCK_GITHUB_CONFIG.clientSecret,
      MOCK_GITHUB_SECRETS.userToken,
      MOCK_GITHUB_SECRETS.installationToken,
      actionsKey.publicKeyBase64,
    ]) {
      assert.equal(combinedLogs.includes(secret), false)
      assert.equal(JSON.stringify(saved.body).includes(secret), false)
    }
  } finally {
    if (server) await server.close()
    await mockServer.close()
  }
})

test('Worker persists the model pool, multiple slots, and routing in D1 without storing raw keys', async () => {
  const keyPair = createTestGitHubKeyPair('pkcs8')
  const actionsKey = createTestActionsKeyPair()
  const mock = createMockGitHub({ publicKey: keyPair.publicKey, actionsKey })
  const mockServer = await startMockGitHubHttpServer(mock)
  const catalogServer = await startMockModelCatalogServer()
  const firstKey = 'sk-or-v1-worker-pool-key-first-1234567890'
  const secondKey = 'sk-or-v1-worker-pool-key-second-9876543210'
  let server
  try {
    server = await startWorkerServer({
      vars: {
        HUB_GITHUB_APP_ID: MOCK_GITHUB_CONFIG.appId,
        HUB_GITHUB_CLIENT_ID: MOCK_GITHUB_CONFIG.clientId,
        HUB_GITHUB_CLIENT_SECRET: MOCK_GITHUB_CONFIG.clientSecret,
        HUB_GITHUB_APP_SLUG: MOCK_GITHUB_CONFIG.slug,
        HUB_GITHUB_APP_PRIVATE_KEY: keyPair.privateKeyPem.replace(/\r?\n/g, '\\n'),
        HUB_GITHUB_API_BASE_URL: mockServer.baseUrl,
        HUB_GITHUB_WEB_BASE_URL: mockServer.baseUrl,
        HUB_MODEL_API_BASE_URL: catalogServer.baseUrl,
      },
    })
    const client = await signedInClient(server)
    const start = await client.request('/api/github/connect/start', { method: 'POST' })
    assert.equal(start.status, 200, JSON.stringify(start.body))
    const install = await client.request('/api/github/connect/install', {
      method: 'POST',
      body: {
        installationId: '4242',
        state: new URL(start.body.installUrl).searchParams.get('state'),
      },
    })
    assert.equal(install.status, 200, JSON.stringify(install.body))
    const complete = await client.request('/api/github/connect/complete', {
      method: 'POST',
      body: {
        code: mock.state.oauthCode,
        state: new URL(install.body.authorizeUrl).searchParams.get('state'),
      },
    })
    assert.equal(complete.status, 200, JSON.stringify(complete.body))
    mock.state.appInstallations = [mock.state.installation]
    await createProject(client, {
      name: 'Worker pool',
      repositoryUrl: 'https://github.com/octocat/hello-world',
      checksCommand: '',
    })

    const empty = await client.request('/api/github/model-pool')
    assert.equal(empty.status, 200, JSON.stringify(empty.body))
    assert.equal(empty.body.providers.length, 5)
    for (const provider of empty.body.providers) {
      assert.equal('freeModels' in provider, false)
      assert.equal('defaultModel' in provider, false)
      assert.ok(provider.modelPrefixes.length > 0)
    }
    assert.equal(empty.body.credentials.length, 0)
    assert.equal(empty.body.projects[0].credentials.length, 0)

    for (const [body, field] of [
      [{ provider: 'openrouter', apiKey: firstKey, extra: true }, '_form'],
      [{ provider: 'openrouter', apiKey: 'AIzaWorkerWrongProviderKey123' }, 'apiKey'],
      [{ provider: 'unknown', apiKey: firstKey }, 'provider'],
    ]) {
      const response = await client.request('/api/github/model-pool/discover', {
        method: 'POST',
        body,
      })
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.equal(response.body.error.code, 'validation_failed')
      assert.ok(response.body.error.fields?.[field], `expected field ${field}`)
      assert.equal(JSON.stringify(response.body).includes(firstKey), false)
    }

    const first = await client.request('/api/github/model-pool/credentials', {
      method: 'POST',
      body: { provider: 'openrouter', label: 'Primary', apiKey: firstKey },
    })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.equal(first.body.credential.slot, 1)
    assert.equal(first.body.credential.secretName, 'OPEN_AGENT_HUB_OPENROUTER_API_KEY')

    const second = await client.request('/api/github/model-pool/credentials', {
      method: 'POST',
      body: { provider: 'openrouter', label: 'Backup', apiKey: secondKey },
    })
    assert.equal(second.status, 200, JSON.stringify(second.body))
    assert.equal(second.body.credential.slot, 2)
    assert.equal(second.body.credential.secretName, 'OPEN_AGENT_HUB_OPENROUTER_API_KEY_2')

    assert.equal(mock.state.calls.actionsSecretPut.length, 2)
    assert.equal(
      actionsKey.decrypt(mock.state.calls.actionsSecretPut[0].payload.encrypted_value),
      firstKey,
    )
    assert.equal(
      actionsKey.decrypt(mock.state.calls.actionsSecretPut[1].payload.encrypted_value),
      secondKey,
    )

    const savedModel = await client.request('/api/github/model-pool/models', {
      method: 'POST',
      body: {
        provider: 'openrouter',
        modelId: 'openrouter/deepseek/deepseek-v4.1-flash',
        displayName: 'DeepSeek Flash',
        credentialId: first.body.credential.id,
        priority: 10,
        tags: ['coding'],
      },
    })
    assert.equal(savedModel.status, 201, JSON.stringify(savedModel.body))
    const patched = await client.request(
      `/api/github/model-pool/models/${savedModel.body.model.id}`,
      { method: 'PATCH', body: { enabled: false, priority: 4, tags: ['planning'] } },
    )
    assert.equal(patched.status, 200, JSON.stringify(patched.body))
    assert.equal(patched.body.model.enabled, false)
    assert.deepEqual(patched.body.model.tags, ['planning'])

    const routing = await client.request('/api/github/model-pool/routing', {
      method: 'PUT',
      body: { fallbackAcrossTags: false, attemptTimeoutSeconds: 240 },
    })
    assert.equal(routing.status, 200, JSON.stringify(routing.body))
    assert.equal(routing.body.routing.maxAttempts, null)

    const overBudget = await client.request('/api/github/model-pool/routing', {
      method: 'PUT',
      body: { attemptTimeoutSeconds: 3600 },
    })
    assert.equal(overBudget.status, 200)
    assert.equal(overBudget.body.routing.attemptTimeoutSeconds, 3600)

    const status = await client.request('/api/github/model-pool')
    assert.equal(status.status, 200, JSON.stringify(status.body))
    assert.equal(status.body.credentials.length, 2)
    assert.equal(status.body.models.length, 1)
    assert.equal(status.body.models[0].enabled, false)
    assert.equal(status.body.routing.fallbackAcrossTags, false)
    assert.equal(status.body.projects[0].credentials.every((entry) => entry.configured), true)
    const serialized = JSON.stringify(status.body) + server.logs.join('')
    for (const secret of [
      firstKey,
      secondKey,
      actionsKey.publicKeyBase64,
      MOCK_GITHUB_CONFIG.clientSecret,
      MOCK_GITHUB_SECRETS.installationToken,
    ]) {
      assert.equal(serialized.includes(secret), false)
    }

    const removed = await client.request(
      `/api/github/model-pool/models/${savedModel.body.model.id}`,
      { method: 'DELETE' },
    )
    assert.equal(removed.status, 200)
    assert.deepEqual(removed.body, { ok: true })
  } finally {
    if (server) await server.close()
    await mockServer.close()
    await catalogServer.close()
  }
})
