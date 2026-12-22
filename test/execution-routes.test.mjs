import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  claimExecutionCallbackNonce,
  getExecutionRun,
  getGitHubConnection,
  getProject,
  getTask,
  insertExecutionRunRows,
  listExecutionRuns,
  saveGitHubConnection,
  setExecutionRunRouting,
  setTaskResultRows,
  updateExecutionRunRows,
  openDatabase,
} from '../server/db.mjs'
import {
  TEST_PASSWORD,
  VALID_PROJECT,
  createClient,
  startTestServer,
} from './helpers.mjs'

const CALLBACK_SECRET = 'test-execution-callback-secret'

function makeStore(db) {
  return {
    async getTask(id) {
      return getTask(db, id)
    },
    async getProject(id) {
      return getProject(db, id)
    },
    async getGitHubConnection() {
      return getGitHubConnection(db)
    },
    async insertExecutionRun(run) {
      insertExecutionRunRows(db, run)
    },
    async getExecutionRun(id) {
      return getExecutionRun(db, id)
    },
    async listExecutionRuns(taskId) {
      return listExecutionRuns(db, taskId)
    },
    async updateExecutionRun(id, patch) {
      updateExecutionRunRows(db, id, patch)
    },
    async claimExecutionCallbackNonce(nonce) {
      return claimExecutionCallbackNonce(db, nonce)
    },
    async setTaskResult(taskId, data) {
      setTaskResultRows(db, taskId, data)
    },
    async setExecutionRunRouting(runId, routing) {
      setExecutionRunRouting(db, runId, routing)
    },
  }
}

function makeFakeGithub() {
  return {
    async findWorkflow() {
      return { id: '42', name: 'Open Agent Hub task runner', path: 'open-agent-hub.yml' }
    },
    async dispatchWorkflow() {
      return { id: 'wr_1', htmlUrl: 'https://github.com/example/notes-app/actions/runs/1' }
    },
  }
}

async function createProjectAndTask(client) {
  const projectResponse = await client.request('/api/projects', {
    method: 'POST',
    body: VALID_PROJECT,
  })
  assert.equal(projectResponse.status, 201, JSON.stringify(projectResponse.body))
  const project = projectResponse.body.project
  const taskResponse = await client.request('/api/tasks', {
    method: 'POST',
    body: { projectId: project.id, prompt: 'Add keyboard shortcuts.' },
  })
  assert.equal(taskResponse.status, 201, JSON.stringify(taskResponse.body))
  return taskResponse.body.task
}

test('execution endpoints start a run, accept an authenticated callback, and reject replays', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'oah-execution-routes-'))
  const dbPath = join(tempDir, 'test.sqlite')
  const db = openDatabase(dbPath)
  saveGitHubConnection(db, {
    installationId: '1',
    accountLogin: 'example',
    accountType: 'User',
    connectedAt: '2026-01-01T00:00:00.000Z',
  })
  const server = await startTestServer({
    dbPath,
    executionStore: makeStore(db),
    executionCallbackSecret: CALLBACK_SECRET,
    executionRunnerSecret: 'test-execution-runner-secret',
    githubActions: makeFakeGithub(),
  })
  try {
    const client = createClient(server.baseUrl)
    const login = await client.login(TEST_PASSWORD)
    assert.equal(login.status, 200)

    const unauthClient = createClient(server.baseUrl)
    const task = await createProjectAndTask(client)

    // Execution routes require a session except the secret-authenticated callback.
    for (const [method, path, body] of [
      ['GET', '/api/execution/config'],
      ['GET', '/api/execution/runs/run_any'],
      ['GET', `/api/tasks/${task.id}/run`],
      ['POST', `/api/tasks/${task.id}/runs`],
    ]) {
      const response = await unauthClient.request(path, { method, body })
      assert.equal(response.status, 401, `${method} ${path}`)
      assert.equal(response.body.error.code, 'authentication_required')
    }

    // Starting a run requires Origin and CSRF.
    const missingCsrf = await client.request(`/api/tasks/${task.id}/runs`, {
      method: 'POST',
      csrf: false,
    })
    assert.equal(missingCsrf.status, 403)
    assert.equal(missingCsrf.body.error.code, 'csrf_failed')

    const config = await client.request('/api/execution/config')
    assert.equal(config.status, 200)
    assert.deepEqual(config.body, { configured: true })

    const startResponse = await client.request(`/api/tasks/${task.id}/runs`, {
      method: 'POST',
    })
    assert.equal(startResponse.status, 200, JSON.stringify(startResponse.body))
    assert.ok(startResponse.body.run.id.startsWith('run_'))
    assert.equal(startResponse.body.task.status, 'running')
    assert.equal(
      startResponse.body.task.runUrl,
      'https://github.com/example/notes-app/actions/runs/1',
    )

    const runId = startResponse.body.run.id
    const taskAfterStart = startResponse.body.task
    assert.equal(taskAfterStart.logs.length, 1)

    // A callback without the secret is rejected.
    const badSecret = await client.request('/api/execution/callback', {
      method: 'POST',
      body: {
        taskId: task.id,
        runId,
        status: 'completed',
        nonce: 'nonce-1',
      },
      csrf: false,
      headers: { 'x-execution-callback-secret': 'wrong-secret' },
    })
    assert.equal(badSecret.status, 401)
    assert.equal(badSecret.body.error.code, 'invalid_execution_secret')

    // A callback with the secret and a valid payload updates the task.
    const callbackResponse = await client.request('/api/execution/callback', {
      method: 'POST',
      body: {
        taskId: task.id,
        runId,
        status: 'completed',
        nonce: 'nonce-1',
        logs: [{ id: 'log_1', at: '2026-01-01T00:01:00.000Z', level: 'success', message: 'Done.' }],
        tests: [{ id: 'tst_1', name: 'unit', outcome: 'passed', durationMs: 5 }],
        changedFiles: [{ path: 'src/a.ts', change: 'modified', additions: 1, deletions: 0 }],
        pullRequest: { url: 'https://github.com/example/notes-app/pull/1', number: 1, title: 'Add keyboard shortcuts.' },
        modelRouting: {
          selectedModel: 'openrouter/z-ai/glm-5.3:free',
          attempts: [
            {
              modelId: 'openrouter/z-ai/glm-5.3:free',
              provider: 'openrouter',
              outcome: 'succeeded',
            },
          ],
        },
      },
      csrf: false,
      headers: { 'x-execution-callback-secret': CALLBACK_SECRET },
    })
    assert.equal(callbackResponse.status, 200, JSON.stringify(callbackResponse.body))
    assert.equal(callbackResponse.body.task.status, 'completed')
    assert.equal(callbackResponse.body.task.logs.length, 1)
    assert.equal(callbackResponse.body.task.tests.length, 1)
    assert.equal(callbackResponse.body.task.changedFiles.length, 1)
    assert.equal(callbackResponse.body.task.pullRequest.number, 1)
    assert.equal(
      callbackResponse.body.task.modelRouting.selectedModel,
      'openrouter/z-ai/glm-5.3:free',
    )

    // Replaying the same nonce is rejected.
    const replay = await client.request('/api/execution/callback', {
      method: 'POST',
      body: {
        taskId: task.id,
        runId,
        status: 'completed',
        nonce: 'nonce-1',
      },
      csrf: false,
      headers: { 'x-execution-callback-secret': CALLBACK_SECRET },
    })
    assert.equal(replay.status, 409)
    assert.equal(replay.body.error.code, 'callback_replay')

    // Run details are readable.
    const runResponse = await client.request(`/api/execution/runs/${runId}`)
    assert.equal(runResponse.status, 200)
    assert.equal(runResponse.body.run.status, 'completed')
    assert.equal(runResponse.body.run.runUrl, 'https://github.com/example/notes-app/actions/runs/1')
    assert.equal(
      runResponse.body.run.modelRouting.selectedModel,
      'openrouter/z-ai/glm-5.3:free',
    )
    assert.equal(runResponse.body.run.modelRouting.attempts.length, 1)

    const taskRunResponse = await client.request(`/api/tasks/${task.id}/run`)
    assert.equal(taskRunResponse.status, 200)
    assert.equal(taskRunResponse.body.run.id, runId)
    assert.equal(taskRunResponse.body.task.status, 'completed')
    assert.equal(
      taskRunResponse.body.task.modelRouting.selectedModel,
      'openrouter/z-ai/glm-5.3:free',
    )
  } finally {
    await server.close()
  }
})

test('execution endpoints fail clearly when the callback secret is not configured', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'oah-execution-unconfigured-'))
  const dbPath = join(tempDir, 'test.sqlite')
  const db = openDatabase(dbPath)
  saveGitHubConnection(db, {
    installationId: '1',
    accountLogin: 'example',
    accountType: 'User',
    connectedAt: '2026-01-01T00:00:00.000Z',
  })
  const server = await startTestServer({
    dbPath,
    executionStore: makeStore(db),
    githubActions: makeFakeGithub(),
  })
  try {
    const client = createClient(server.baseUrl)
    const login = await client.login(TEST_PASSWORD)
    assert.equal(login.status, 200)

    const config = await client.request('/api/execution/config')
    assert.equal(config.status, 200)
    assert.deepEqual(config.body, { configured: false })

    const task = await createProjectAndTask(client)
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
        nonce: 'nonce-unconfigured',
      },
      csrf: false,
      headers: { 'x-execution-callback-secret': 'any-secret' },
    })
    assert.equal(callback.status, 503)
    assert.equal(callback.body.error.code, 'execution_not_configured')

    const taskAfter = await client.request(`/api/tasks/${task.id}`)
    assert.equal(taskAfter.status, 200)
    assert.equal(taskAfter.body.task.status, 'queued')
    assert.equal(listExecutionRuns(db, task.id).length, 0)
  } finally {
    await server.close()
  }
})
