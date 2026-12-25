import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyExecutionCallback,
  claimNextModelAttempt,
  ExecutionRunnerError,
  getRunnerContext,
  getRunnerTargetToken,
  recordRunnerCatalogPreflight,
  startTaskRun,
  syncTaskRun,
} from '../server/execution-runner.mjs'

function createId(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`
}

function createFakeStore({ task, project, connection }) {
  const state = {
    task,
    project,
    connection: connection ?? null,
    runs: new Map(),
    nonces: new Set(),
  }
  return {
    async getTask(id) {
      return state.task && state.task.id === id ? state.task : null
    },
    async getProject(id) {
      return state.project && state.project.id === id ? state.project : null
    },
    async getGitHubConnection() {
      return state.connection
    },
    async insertExecutionRun(run) {
      state.runs.set(run.id, run)
    },
    async getExecutionRun(id) {
      return state.runs.get(id) ?? null
    },
    async listExecutionRuns(taskId) {
      return [...state.runs.values()].filter((run) => run.taskId === taskId)
    },
    async updateExecutionRun(id, patch) {
      const run = state.runs.get(id)
      if (!run) throw new Error('run missing')
      Object.assign(run, patch)
    },
    async claimExecutionCallbackNonce(nonce) {
      if (state.nonces.has(nonce)) return false
      state.nonces.add(nonce)
      return true
    },
    async setTaskResult(taskId, data) {
      const task = await this.getTask(taskId)
      if (!task) throw new Error('task missing')
      if (data.status !== undefined) task.status = data.status
      if (data.updatedAt !== undefined) task.updatedAt = data.updatedAt
      if (data.runUrl !== undefined) task.runUrl = data.runUrl
      if (data.pullRequest !== undefined) task.pullRequest = data.pullRequest
      if (data.errorMessage !== undefined) task.errorMessage = data.errorMessage
      if (data.logs !== undefined) task.logs = data.logs
      if (data.tests !== undefined) task.tests = data.tests
      if (data.changedFiles !== undefined) task.changedFiles = data.changedFiles
    },
  }
}

function createFakeGithub({
  workflow = null,
  dispatchShouldFail = false,
  htmlUrl = 'https://github.com/o/r/actions/runs/1',
} = {}) {
  const calls = { findWorkflow: [], dispatchWorkflow: [] }
  return {
    calls,
    async findWorkflow({ owner, repo }) {
      calls.findWorkflow.push({ owner, repo })
      return workflow
    },
    async dispatchWorkflow(params) {
      calls.dispatchWorkflow.push(params)
      if (dispatchShouldFail) throw new Error('dispatch failed')
      return { id: htmlUrl ? 'wr_1' : null, htmlUrl }
    },
  }
}

const PROJECT = {
  id: 'prj_1',
  name: 'repo',
  repositoryUrl: 'https://github.com/o/r',
  defaultBranch: 'main',
  checksCommand: 'npm test',
  createdAt: '2026-01-01T00:00:00.000Z',
}

const CONNECTION = { installationId: '1', accountLogin: 'o', accountType: 'User', connectedAt: '2026-01-01T00:00:00.000Z' }

function createTask(overrides = {}) {
  return {
    id: 'tsk_1',
    projectId: 'prj_1',
    prompt: 'Add a feature',
    status: 'queued',
    branchName: 'agent/add-a-feature-abc123',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    logs: [],
    tests: [],
    changedFiles: [],
    ...overrides,
  }
}

test('startTaskRun creates a run, dispatches the workflow, and moves the task to running', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({
    workflow: { id: '42', name: 'Open Agent Hub task runner', path: 'open-agent-hub.yml' },
  })

  const result = await startTaskRun(store, github, task.id)

  assert.equal(github.calls.findWorkflow.length, 1)
  assert.equal(github.calls.findWorkflow[0].owner, 'abdulazizacc')
  assert.equal(github.calls.findWorkflow[0].repo, 'open-agent-hub')
  assert.equal(github.calls.dispatchWorkflow.length, 1)
  assert.equal(github.calls.dispatchWorkflow[0].ref, 'master')
  assert.equal(github.calls.dispatchWorkflow[0].workflowId, '42')
  assert.deepEqual(github.calls.dispatchWorkflow[0].inputs, {
    task_id: task.id,
    run_id: github.calls.dispatchWorkflow[0].inputs.run_id,
  })
  assert.ok(github.calls.dispatchWorkflow[0].inputs.run_id.startsWith('run_'))

  assert.ok(result.run.id.startsWith('run_'))
  assert.equal(result.run.status, 'running')
  assert.equal(result.run.repositoryUrl, PROJECT.repositoryUrl)
  assert.equal(result.run.workflowId, '42')
  assert.equal(result.run.runUrl, 'https://github.com/o/r/actions/runs/1')
  assert.equal(result.task.status, 'running')
  assert.equal(result.task.runUrl, 'https://github.com/o/r/actions/runs/1')
  assert.equal(result.task.logs.length, 1)
  assert.equal(result.task.logs[0].level, 'info')
})

test('startTaskRun marks the run failed and keeps the task queued when dispatch fails', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({
    workflow: { id: '42', path: 'open-agent-hub.yml' },
    dispatchShouldFail: true,
  })

  await assert.rejects(
    startTaskRun(store, github, task.id),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'workflow_dispatch_failed')
      assert.equal(error.status, 502)
      return true
    },
  )
  assert.equal(task.status, 'queued')
  const runs = await store.listExecutionRuns(task.id)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].status, 'failed')
  assert.equal(runs[0].runUrl, null)
})

test('startTaskRun fails clearly when the workflow is missing and creates no run', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: null })

  await assert.rejects(
    startTaskRun(store, github, task.id),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'github_actions_workflow_missing')
      assert.equal(error.status, 404)
      return true
    },
  )
  assert.equal((await store.listExecutionRuns(task.id)).length, 0)
  assert.equal(task.status, 'queued')
})

test('startTaskRun rejects tasks that are not queued', async () => {
  const task = createTask({ status: 'running' })
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })

  await assert.rejects(
    startTaskRun(store, github, task.id),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'task_not_runnable')
      return true
    },
  )
})

test('startTaskRun reports a missing GitHub connection', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: null })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })

  await assert.rejects(
    startTaskRun(store, github, task.id),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'github_not_connected')
      return true
    },
  )
})

test('a completed callback replaces task logs, tests, changed files, PR, and terminal status', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)
  const runId = started.run.id

  const payload = {
    taskId: task.id,
    runId,
    status: 'completed',
    nonce: 'nonce-1',
    logs: [
      { id: 'log_1', at: '2026-01-01T00:01:00.000Z', level: 'success', message: 'Done.' },
    ],
    tests: [{ id: 'tst_1', name: 'unit', outcome: 'passed', durationMs: 5 }],
    changedFiles: [{ path: 'src/a.ts', change: 'modified', additions: 1, deletions: 0 }],
    pullRequest: { url: 'https://github.com/o/r/pull/1', number: 1, title: 'Add a feature' },
  }

  const result = await applyExecutionCallback(store, payload)

  assert.equal(result.task.status, 'completed')
  assert.equal(result.task.logs.length, 1)
  assert.equal(result.task.logs[0].message, 'Done.')
  assert.equal(result.task.tests.length, 1)
  assert.equal(result.task.tests[0].name, 'unit')
  assert.equal(result.task.changedFiles.length, 1)
  assert.equal(result.task.changedFiles[0].path, 'src/a.ts')
  assert.equal(result.task.pullRequest.number, 1)
  assert.equal(result.task.pullRequest.url, 'https://github.com/o/r/pull/1')
  assert.equal(result.task.runUrl, 'https://github.com/o/r/actions/runs/1')

  const run = await store.getExecutionRun(runId)
  assert.equal(run.status, 'completed')
  assert.equal(run.pullRequest.url, 'https://github.com/o/r/pull/1')

  // Replaying the same nonce is rejected.
  await assert.rejects(
    applyExecutionCallback(store, payload),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'callback_replay')
      return true
    },
  )
})

test('callbacks after the run finished are rejected', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)

  await applyExecutionCallback(store, {
    taskId: task.id,
    runId: started.run.id,
    status: 'completed',
    nonce: 'nonce-done',
  })

  await assert.rejects(
    applyExecutionCallback(store, {
      taskId: task.id,
      runId: started.run.id,
      status: 'failed',
      nonce: 'nonce-late',
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'run_already_finished')
      return true
    },
  )
})

test('callbacks are rejected before the task is running', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)

  // Simulate a task that never started (queued).
  const task2 = createTask()
  const store2 = createFakeStore({ task: task2, project: PROJECT, connection: CONNECTION })
  const run2 = {
    id: 'run_2',
    taskId: task2.id,
    repositoryUrl: PROJECT.repositoryUrl,
    branchName: task2.branchName,
    status: 'running',
    workflowId: '42',
    workflowName: 'open-agent-hub.yml',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  await store2.insertExecutionRun(run2)
  await store2.updateExecutionRun(run2.id, { status: 'running' })

  await assert.rejects(
    applyExecutionCallback(store2, {
      taskId: task2.id,
      runId: run2.id,
      status: 'completed',
      nonce: 'n1',
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'task_not_running')
      return true
    },
  )
})

test('callback payload validation rejects unknown fields and bad shapes', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })

  await assert.rejects(
    applyExecutionCallback(store, { taskId: task.id, runId: 'run_1', status: 'completed' }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'invalid_callback')
      return true
    },
  )

  await assert.rejects(
    applyExecutionCallback(store, {
      taskId: task.id,
      runId: 'run_1',
      status: 'completed',
      nonce: 'n',
      extra: true,
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'invalid_callback')
      return true
    },
  )

  await assert.rejects(
    applyExecutionCallback(store, {
      taskId: task.id,
      runId: 'run_1',
      status: 'bogus',
      nonce: 'n',
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'invalid_callback')
      return true
    },
  )
})

test('startTaskRun keeps the run alive when GitHub reports no run URL yet', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({
    workflow: { id: '42', path: 'open-agent-hub.yml' },
    htmlUrl: null,
  })

  const result = await startTaskRun(store, github, task.id)

  assert.equal(result.run.status, 'running')
  assert.equal(result.run.runUrl, null)
  assert.equal(result.task.status, 'running')
  assert.equal(result.task.runUrl, null)
  assert.equal(result.task.logs.length, 1)
  assert.match(result.task.logs[0].message, /dispatched/i)
})

test('a callback can supply the GitHub Actions run URL', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({
    workflow: { id: '42', path: 'open-agent-hub.yml' },
    htmlUrl: null,
  })
  const started = await startTaskRun(store, github, task.id)

  const result = await applyExecutionCallback(store, {
    taskId: task.id,
    runId: started.run.id,
    status: 'completed',
    nonce: 'nonce-run-url',
    runUrl: 'https://github.com/o/r/actions/runs/2',
  })

  assert.equal(result.task.runUrl, 'https://github.com/o/r/actions/runs/2')
  const run = await store.getExecutionRun(started.run.id)
  assert.equal(run.runUrl, 'https://github.com/o/r/actions/runs/2')
})

test('a callback rejects a non-https run URL', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)

  await assert.rejects(
    applyExecutionCallback(store, {
      taskId: task.id,
      runId: started.run.id,
      status: 'completed',
      nonce: 'nonce-bad-run-url',
      runUrl: 'javascript:alert(1)',
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'invalid_callback')
      return true
    },
  )
})

test('the workflow validates a non-secret model plan and falls back across bounded provider slots', () => {
  const workflow = readFileSync(new URL('../workflows/open-agent-hub.yml', import.meta.url), 'utf8')
  const copy = readFileSync(
    new URL('../.github/workflows/open-agent-hub.yml', import.meta.url),
    'utf8',
  )
  assert.match(copy, /name: Open Agent Hub task runner/)
  assert.match(workflow, /name: Open Agent Hub task runner/)
  assert.equal(/keyless/i.test(workflow), false)
  assert.equal(/OPEN_AGENT_HUB_MODEL_KEY/.test(workflow), false)
  assert.equal(/vars\.OPEN_AGENT_HUB_MODEL\b/.test(workflow), false)
  assert.equal(/OPEN_AGENT_HUB_MODEL_CONFIGURED/.test(workflow), false)
  assert.match(workflow, /target_repository:/)
  assert.match(workflow, /api\/execution\/runner\/context/)
  assert.match(workflow, /api\/execution\/runner\/token/)
  assert.match(workflow, /permissions: \{\}/)
  assert.match(workflow, /unset GITHUB_TOKEN GH_TOKEN CALLBACK_SECRET RUNNER_SECRET/)
  assert.doesNotMatch(workflow, /target\.write\(text\)/)
  assert.match(workflow, /model-plan\.json/)
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_OPENCODE_API_KEY_1: \$\{\{ secrets\.OPEN_AGENT_HUB_OPENCODE_API_KEY \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_OPENCODE_API_KEY_2: \$\{\{ secrets\.OPEN_AGENT_HUB_OPENCODE_API_KEY_2 \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_OPENCODE_API_KEY_3: \$\{\{ secrets\.OPEN_AGENT_HUB_OPENCODE_API_KEY_3 \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_OPENROUTER_API_KEY_1: \$\{\{ secrets\.OPEN_AGENT_HUB_OPENROUTER_API_KEY \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_OPENROUTER_API_KEY_2: \$\{\{ secrets\.OPEN_AGENT_HUB_OPENROUTER_API_KEY_2 \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_OPENROUTER_API_KEY_3: \$\{\{ secrets\.OPEN_AGENT_HUB_OPENROUTER_API_KEY_3 \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_GEMINI_API_KEY_1: \$\{\{ secrets\.OPEN_AGENT_HUB_GEMINI_API_KEY \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_GEMINI_API_KEY_2: \$\{\{ secrets\.OPEN_AGENT_HUB_GEMINI_API_KEY_2 \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_GEMINI_API_KEY_3: \$\{\{ secrets\.OPEN_AGENT_HUB_GEMINI_API_KEY_3 \}\}/,
  )
  assert.match(workflow, /OPENCODE_API_KEY/)
  assert.match(workflow, /OPENROUTER_API_KEY/)
  assert.match(workflow, /GEMINI_API_KEY/)
  assert.match(workflow, /GOOGLE_GENERATIVE_AI_API_KEY/)
  assert.match(workflow, /GOOGLE_API_KEY/)
  assert.match(
    workflow,
    /const RETRYABLE = new Set\(\['rate_limit', 'transient', 'timeout', 'model_unavailable', 'missing_key'\]\)/,
  )
  assert.match(
    workflow,
    /\['run', '--standalone', '--auto', '--model', attempt\.modelId, '--', prompt\]/,
  )
  assert.match(workflow, /key\.startsWith\('OPEN_AGENT_HUB_'\)/)
  assert.match(workflow, /modelRouting/)
  assert.match(workflow, /agent-error/)
  assert.match(workflow, /The model provider rejected the saved API key or its credits/)
  assert.match(workflow, /runUrl: `https:\/\/github\.com\/\$\{process\.env\.GITHUB_REPOSITORY\}/)
  assert.match(workflow, /const MAX_TOTAL_ATTEMPT_SECONDS = 8400/)
  assert.match(workflow, /INACTIVITY_TIMEOUT_MS/)
  assert.match(workflow, /Open Agent Hub model plan/)
  assert.match(workflow, /Only one model is eligible for this run/)
  assert.match(workflow, /\[REDACTED\]/)
  assert.match(workflow, /\[opencode\]/)
  assert.match(workflow, /timeoutKind/)
  assert.match(workflow, /ls-remote --heads/)
  assert.match(workflow, /commit --allow-empty/)
  assert.match(workflow, /empty-repository/)
  assert.match(workflow, /Checking out \$\{TARGET_REPO\} failed:/)
  assert.match(workflow, /Creating task branch \$\{TASK_BRANCH\} failed:/)
})

test('startTaskRun reports a missing Actions permission clearly', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = {
    async findWorkflow() {
      return { id: '42', path: 'open-agent-hub.yml' }
    },
    async dispatchWorkflow() {
      const error = new Error('forbidden')
      error.code = 'github_actions_forbidden'
      throw error
    },
  }

  await assert.rejects(
    startTaskRun(store, github, task.id),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'workflow_dispatch_forbidden')
      assert.match(error.message, /Actions read and write/)
      return true
    },
  )
  const runs = await store.listExecutionRuns(task.id)
  assert.equal(runs[0].status, 'failed')
})

test('startTaskRun omits a blank checks command from dispatch inputs', async () => {
  const task = createTask()
  const store = createFakeStore({
    task,
    project: { ...PROJECT, checksCommand: '' },
    connection: CONNECTION,
  })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })

  await startTaskRun(store, github, task.id)

  assert.deepEqual(github.calls.dispatchWorkflow[0].inputs, {
    task_id: task.id,
    run_id: github.calls.dispatchWorkflow[0].inputs.run_id,
  })
})

test('syncTaskRun marks a task failed when the workflow failed without a callback', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)

  github.getWorkflowRun = async () => ({
    id: '1',
    status: 'completed',
    conclusion: 'failure',
    htmlUrl: started.run.runUrl,
    started: true,
    failedSteps: ['Run agent'],
  })
  const synced = await syncTaskRun(store, github, task.id)

  assert.equal(synced.task.status, 'failed')
  assert.match(synced.task.errorMessage, /Run agent/)
  assert.equal(synced.run.status, 'failed')
  assert.equal(synced.task.logs.length, 2)
  assert.equal(synced.task.logs[1].level, 'error')
})

test('syncTaskRun explains a job that never started', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)

  github.getWorkflowRun = async () => ({
    id: '1',
    status: 'completed',
    conclusion: 'failure',
    htmlUrl: started.run.runUrl,
    started: false,
    failedSteps: [],
  })
  const synced = await syncTaskRun(store, github, task.id)

  assert.equal(synced.task.status, 'failed')
  assert.match(synced.task.errorMessage, /did not start/)
})

test('syncTaskRun leaves the task running while the workflow is still active', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)

  let calls = 0
  github.getWorkflowRun = async () => {
    calls += 1
    return {
      id: '1',
      status: 'in_progress',
      conclusion: null,
      htmlUrl: started.run.runUrl,
      started: false,
      failedSteps: [],
    }
  }
  const synced = await syncTaskRun(store, github, task.id)

  assert.equal(calls, 1)
  assert.equal(synced.task.status, 'running')
  assert.equal(synced.run.status, 'running')
})

test('syncTaskRun completes a task when GitHub reports success without a callback', async () => {
  const task = createTask()
  const store = createFakeStore({ task, project: PROJECT, connection: CONNECTION })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)

  github.getWorkflowRun = async () => ({
    id: '1',
    status: 'completed',
    conclusion: 'success',
    htmlUrl: started.run.runUrl,
    started: true,
    failedSteps: [],
  })
  const synced = await syncTaskRun(store, github, task.id)

  assert.equal(synced.task.status, 'completed')
  assert.equal(synced.run.status, 'completed')
  assert.equal(synced.task.logs.length, 2)
})

function createModelPoolStore({
  task,
  project = PROJECT,
  connection = CONNECTION,
  credentials = [],
  models = [],
  routing = { maxAttempts: 3, fallbackAcrossTags: true, attemptTimeoutSeconds: 1800 },
  legacyConfig = null,
  health = [],
}) {
  const store = createFakeStore({ task, project, connection })
  const routingByRun = new Map()
  const plansByRun = new Map()
  const healthByKey = new Map(
    health.map((record) => [`${record.provider}|${record.modelId}|${record.slot}`, { ...record }]),
  )
  return {
    ...store,
    routingByRun,
    plansByRun,
    healthByKey,
    async setExecutionRunPlan(runId, value) {
      plansByRun.set(runId, value)
    },
    async getExecutionRunPlan(runId) {
      return plansByRun.get(runId) ?? null
    },
    async listAgentModels() {
      return models
    },
    async listModelCredentials() {
      return credentials
    },
    async getAgentRouting() {
      return routing
    },
    async getAgentConfig() {
      return legacyConfig
    },
    async listModelHealth() {
      return [...healthByKey.values()].map((record) => ({ ...record }))
    },
    async getModelHealth(identity) {
      const record = healthByKey.get(
        `${identity.provider}|${identity.modelId}|${identity.slot}`,
      )
      return record ? { ...record } : null
    },
    async saveModelHealth(record) {
      healthByKey.set(`${record.provider}|${record.modelId}|${record.slot}`, { ...record })
      return { ...record }
    },
    async setExecutionRunRouting(runId, value) {
      routingByRun.set(runId, value)
      task.modelRouting = value
      const run = await store.getExecutionRun(runId)
      if (run) run.modelRouting = value
    },
  }
}

test('startTaskRun dispatches a priority and capability routing plan and records callback attempts', async () => {
  const task = createTask({ prompt: 'Add a regression test for the parser' })
  const store = createModelPoolStore({
    task,
    credentials: [
      { id: 'mcr_or', provider: 'openrouter', slot: 1, validationStatus: 'unknown' },
      { id: 'mcr_google', provider: 'gemini', slot: 1, validationStatus: 'unknown' },
    ],
    models: [
      {
        id: 'mdl_disabled',
        provider: 'openrouter',
        modelId: 'openrouter/disabled/model',
        displayName: 'Disabled',
        credentialId: 'mcr_or',
        enabled: false,
        priority: 1,
        tags: ['coding'],
      },
      {
        id: 'mdl_plan',
        provider: 'openrouter',
        modelId: 'openrouter/planning/model',
        displayName: 'Planner',
        credentialId: 'mcr_or',
        enabled: true,
        priority: 1,
        tags: ['planning'],
      },
      {
        id: 'mdl_or_coding',
        provider: 'openrouter',
        modelId: 'openrouter/deepseek/deepseek-v4.1-flash',
        displayName: 'OpenRouter Coding',
        credentialId: 'mcr_or',
        enabled: true,
        priority: 10,
        tags: ['coding'],
      },
      {
        id: 'mdl_google_coding',
        provider: 'gemini',
        modelId: 'google/gemini-3.8-flash',
        displayName: 'Gemini Coding',
        credentialId: 'mcr_google',
        enabled: true,
        priority: 20,
        tags: ['coding', 'general'],
      },
    ],
    routing: { maxAttempts: 2, fallbackAcrossTags: false, attemptTimeoutSeconds: 300 },
  })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })

  const started = await startTaskRun(store, github, task.id)

  const plan = await store.getExecutionRunPlan(started.run.id)
  assert.deepEqual(plan, {
    candidates: [
      {
        modelId: 'openrouter/deepseek/deepseek-v4.1-flash',
        provider: 'openrouter',
        slot: 1,
        displayName: 'OpenRouter Coding',
        reason: 'capability:coding',
        priority: 10,
        matched: true,
      },
      {
        modelId: 'google/gemini-3.8-flash',
        provider: 'gemini',
        slot: 1,
        displayName: 'Gemini Coding',
        reason: 'general capability',
        priority: 20,
        matched: true,
      },
    ],
    maxAttempts: 2,
    timeoutSeconds: 300,
  })
  assert.equal(started.task.modelRouting.selectedModel, null)
  assert.deepEqual(
    started.task.modelRouting.attempts.map((attempt) => ({
      modelId: attempt.modelId,
      outcome: attempt.outcome,
    })),
    [
      { modelId: 'openrouter/deepseek/deepseek-v4.1-flash', outcome: 'planned' },
      { modelId: 'google/gemini-3.8-flash', outcome: 'planned' },
    ],
  )
  assert.match(started.task.logs[0].message, /Planned model order/)
  assert.equal(JSON.stringify(github.calls.dispatchWorkflow).includes('OPEN_AGENT_HUB_'), false)

  const callbackPayload = {
    taskId: task.id,
    runId: started.run.id,
    status: 'completed',
    nonce: 'nonce-routing-success',
    logs: [
      {
        id: 'log_r1',
        at: '2026-01-01T00:01:00.000Z',
        level: 'success',
        message: 'Model fallback succeeded.',
      },
    ],
    modelRouting: {
      selectedModel: 'google/gemini-3.8-flash',
      attempts: [
        {
          modelId: 'openrouter/deepseek/deepseek-v4.1-flash',
          provider: 'openrouter',
          outcome: 'failed',
          reason: 'rate_limit',
          detail: 'provider responded 429; last output: rate limited',
        },
        {
          modelId: 'google/gemini-3.8-flash',
          provider: 'gemini',
          outcome: 'succeeded',
          reason: 'completed',
        },
      ],
    },
  }
  const applied = await applyExecutionCallback(store, callbackPayload)
  assert.equal(applied.task.status, 'completed')
  assert.deepEqual(applied.task.modelRouting, callbackPayload.modelRouting)
  assert.equal(
    applied.task.modelRouting.attempts[0].detail,
    'provider responded 429; last output: rate limited',
  )
  assert.deepEqual(store.routingByRun.get(started.run.id), callbackPayload.modelRouting)

  await assert.rejects(
    applyExecutionCallback(store, {
      taskId: task.id,
      runId: started.run.id,
      status: 'failed',
      nonce: 'nonce-routing-invalid-detail',
      modelRouting: {
        selectedModel: null,
        attempts: [
          {
            modelId: 'openrouter/deepseek/deepseek-v4.1-flash',
            provider: 'openrouter',
            outcome: 'failed',
            reason: 'timeout',
            detail: 'line one\nline two',
          },
        ],
      },
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'invalid_callback')
      return true
    },
  )

  await assert.rejects(
    applyExecutionCallback(store, {
      taskId: task.id,
      runId: started.run.id,
      status: 'failed',
      nonce: 'nonce-routing-invalid',
      modelRouting: {
        selectedModel: 'not a valid model!',
        attempts: [],
      },
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'invalid_callback')
      return true
    },
  )
})

test('central runner serves stored context and only mints a token for the registered target', async () => {
  const task = createTask()
  const store = createModelPoolStore({
    task,
    legacyConfig: { provider: 'openrouter', model: 'openrouter/example/model' },
  })
  const github = createFakeGithub({ workflow: { id: '42', path: '.github/workflows/open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)
  const request = { taskId: task.id, runId: started.run.id, targetRepository: 'o/r' }
  const context = await getRunnerContext(store, request)
  assert.equal(context.prompt, task.prompt)
  assert.equal(context.targetRepository, 'o/r')
  assert.equal(context.checksCommand, PROJECT.checksCommand)
  assert.equal(context.modelPlan.attempts[0].modelId, 'openrouter/example/model')
  assert.equal(context.modelPlan.maxAttempts, 1)
  const calls = []
  const token = await getRunnerTargetToken(store, {
    async createTargetToken(target) {
      calls.push(target)
      return { token: 'short-lived-token', repository: 'o/r', permissions: { contents: 'write', pull_requests: 'write' } }
    },
  }, request)
  assert.equal(token.token, 'short-lived-token')
  assert.deepEqual(calls, [{ owner: 'o', repo: 'r' }])
  await assert.rejects(getRunnerContext(store, { ...request, targetRepository: 'attacker/repo' }), { code: 'target_repository_not_allowed' })
  await assert.rejects(getRunnerTargetToken(store, { createTargetToken() { throw new Error('called') } }, { ...request, targetRepository: 'attacker/repo' }), { code: 'target_repository_not_allowed' })
  assert.deepEqual(calls, [{ owner: 'o', repo: 'r' }])
})

test('runner context includes bounded conversation history before a follow-up', async () => {
  const task = createTask({ conversationId: 'conv_one', prompt: 'Also update the tests.' })
  const store = createModelPoolStore({
    task,
    legacyConfig: { provider: 'openrouter', model: 'openrouter/example/model' },
  })
  store.listConversationMessages = async () => [
    { role: 'user', taskId: 'tsk_previous', content: 'Add a dark mode toggle.' },
    { role: 'agent', taskId: 'tsk_previous', content: 'Request completed. Pull request: https://github.com/o/r/pull/7' },
    { role: 'user', taskId: task.id, content: task.prompt },
  ]
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)
  const context = await getRunnerContext(store, {
    taskId: task.id, runId: started.run.id, targetRepository: 'o/r',
  })
  assert.match(context.prompt, /Add a dark mode toggle/)
  assert.match(context.prompt, /Current request:\nAlso update the tests/)
  assert.ok(context.prompt.length <= 4000)
})

test('startTaskRun refuses to dispatch when no enabled model has a credential', async () => {
  const task = createTask()
  const store = createModelPoolStore({
    task,
    credentials: [],
    models: [
      {
        id: 'mdl_1',
        provider: 'openrouter',
        modelId: 'openrouter/deepseek/deepseek-v4.1-flash',
        displayName: 'Disabled',
        credentialId: 'mcr_missing',
        enabled: false,
        priority: 1,
        tags: [],
      },
    ],
  })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })

  await assert.rejects(
    startTaskRun(store, github, task.id),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'model_pool_empty')
      assert.equal(error.status, 409)
      assert.match(error.message, /No enabled model/)
      return true
    },
  )
  assert.equal(github.calls.dispatchWorkflow.length, 0)
})

test('startTaskRun builds a fresh plan per run and leaves earlier run routing snapshots untouched', async () => {
  const credentials = [
    { id: 'mcr_or', provider: 'openrouter', slot: 1, validationStatus: 'unknown' },
  ]
  const routing = { maxAttempts: 2, fallbackAcrossTags: true, attemptTimeoutSeconds: 300 }
  const models = [
    {
      id: 'mdl_free_one',
      provider: 'openrouter',
      modelId: 'openrouter/z-ai/glm-5.3:free',
      displayName: 'Free One',
      credentialId: 'mcr_or',
      enabled: true,
      priority: 10,
      tags: ['coding'],
    },
    {
      id: 'mdl_free_two',
      provider: 'openrouter',
      modelId: 'openrouter/nvidia/nemotron-3.5-lightning:free',
      displayName: 'Free Two',
      credentialId: 'mcr_or',
      enabled: true,
      priority: 20,
      tags: ['coding'],
    },
  ]
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const firstTask = createTask({ prompt: 'Implement the feature and add tests' })
  const firstStore = createModelPoolStore({
    task: firstTask,
    credentials,
    models,
    routing,
  })
  const firstRun = await startTaskRun(firstStore, github, firstTask.id)
  const firstPlan = await firstStore.getExecutionRunPlan(firstRun.run.id)
  assert.deepEqual(
    firstPlan.candidates.map((attempt) => attempt.modelId),
    ['openrouter/z-ai/glm-5.3:free', 'openrouter/nvidia/nemotron-3.5-lightning:free'],
  )
  assert.deepEqual(
    firstRun.run.modelRouting.attempts.map((attempt) => ({
      modelId: attempt.modelId,
      outcome: attempt.outcome,
    })),
    [
      { modelId: 'openrouter/z-ai/glm-5.3:free', outcome: 'planned' },
      { modelId: 'openrouter/nvidia/nemotron-3.5-lightning:free', outcome: 'planned' },
    ],
  )

  // Change routing/model pool after the first run started; a new run uses the
  // fresh plan while the first run's stored snapshot stays intact.
  models.splice(0, models.length, {
    id: 'mdl_custom',
    provider: 'openrouter',
    modelId: 'openrouter/custom/manual-model',
    displayName: 'Custom',
    credentialId: 'mcr_or',
    enabled: true,
    priority: 1,
    tags: ['coding'],
  })
  routing.maxAttempts = 1
  routing.fallbackAcrossTags = false
  const secondTask = createTask({ prompt: 'Implement the feature and add tests' })
  const secondStore = createModelPoolStore({
    task: secondTask,
    credentials,
    models,
    routing,
  })
  const secondRun = await startTaskRun(secondStore, github, secondTask.id)
  const secondPlan = await secondStore.getExecutionRunPlan(secondRun.run.id)
  assert.deepEqual(secondPlan, {
    candidates: [
      {
        modelId: 'openrouter/custom/manual-model',
        provider: 'openrouter',
        slot: 1,
        displayName: 'Custom',
        reason: 'capability:coding',
        priority: 1,
        matched: true,
      },
    ],
    maxAttempts: 1,
    timeoutSeconds: 300,
  })
  assert.equal(secondRun.run.modelRouting.attempts[0].modelId, 'openrouter/custom/manual-model')
  assert.equal(
    firstStore.routingByRun.get(firstRun.run.id).attempts[0].modelId,
    'openrouter/z-ai/glm-5.3:free',
  )
})

test('startTaskRun returns actionable errors for invalid credentials and unmatched capability pools', async () => {
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const invalidTask = createTask()
  const invalidStore = createModelPoolStore({
    task: invalidTask,
    credentials: [
      { id: 'mcr_bad', provider: 'openrouter', slot: 1, validationStatus: 'invalid' },
    ],
    models: [
      {
        id: 'mdl_invalid',
        provider: 'openrouter',
        modelId: 'openrouter/z-ai/glm-5.3:free',
        displayName: 'Invalid key model',
        credentialId: 'mcr_bad',
        enabled: true,
        priority: 1,
        tags: ['coding'],
      },
    ],
  })
  await assert.rejects(startTaskRun(invalidStore, github, invalidTask.id), (error) => {
    assert.ok(error instanceof ExecutionRunnerError)
    assert.equal(error.code, 'model_pool_empty')
    assert.equal(error.status, 409)
    assert.match(error.message, /OpenRouter key slot 1/)
    assert.match(error.message, /invalid/i)
    return true
  })

  const unmatchedTask = createTask({ prompt: 'Implement the coding feature and add tests' })
  const unmatchedStore = createModelPoolStore({
    task: unmatchedTask,
    credentials: [{ id: 'mcr_or', provider: 'openrouter', slot: 1, validationStatus: 'unknown' }],
    models: [
      {
        id: 'mdl_planning',
        provider: 'openrouter',
        modelId: 'openrouter/z-ai/glm-5.3:free',
        displayName: 'Planner',
        credentialId: 'mcr_or',
        enabled: true,
        priority: 1,
        tags: ['planning'],
      },
    ],
    routing: { maxAttempts: 3, fallbackAcrossTags: false, attemptTimeoutSeconds: 1800 },
  })
  await assert.rejects(startTaskRun(unmatchedStore, github, unmatchedTask.id), (error) => {
    assert.ok(error instanceof ExecutionRunnerError)
    assert.equal(error.code, 'model_pool_empty')
    assert.match(error.message, /capability tags/)
    assert.match(error.message, /fallback across tags/i)
    return true
  })
  assert.equal(github.calls.dispatchWorkflow.length, 0)
})

test('startTaskRun keeps an existing legacy model config usable until pool models exist', async () => {
  const task = createTask()
  const store = createModelPoolStore({
    task,
    legacyConfig: {
      provider: 'openrouter',
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })

  const started = await startTaskRun(store, github, task.id)

  const plan = await store.getExecutionRunPlan(started.run.id)
  assert.deepEqual(plan, {
    candidates: [
      {
        modelId: 'openrouter/deepseek/deepseek-v4.1-flash',
        provider: 'openrouter',
        slot: 1,
        displayName: 'openrouter/deepseek/deepseek-v4.1-flash',
        reason: 'legacy active model',
        priority: 100,
        matched: true,
      },
    ],
    maxAttempts: 1,
    timeoutSeconds: 1800,
  })
})

test('catalog preflight accepts workflow payload with results', async () => {
  const task = createTask()
  const store = createModelPoolStore({
    task,
    credentials: [{ id: 'mcr_or', provider: 'openrouter', slot: 1, validationStatus: 'unknown' }],
    models: routingModels(),
  })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)
  const result = await recordRunnerCatalogPreflight(store, {
    taskId: task.id,
    runId: started.run.id,
    targetRepository: 'o/r',
    results: [{ provider: 'openrouter', slot: 1, status: 'timeout', complete: false, modelIds: [] }],
  })
  assert.equal(result.skipped.length, 0)
  assert.ok(result.eligibleCount > 0)
})

function routingModels() {
  return [
    {
      id: 'mdl_a',
      provider: 'openrouter',
      modelId: 'openrouter/a-model',
      displayName: 'Model A',
      credentialId: 'mcr_or',
      enabled: true,
      priority: 10,
      tags: ['coding'],
    },
    {
      id: 'mdl_b',
      provider: 'openrouter',
      modelId: 'openrouter/b-model',
      displayName: 'Model B',
      credentialId: 'mcr_or',
      enabled: true,
      priority: 20,
      tags: ['coding'],
    },
    {
      id: 'mdl_c',
      provider: 'openrouter',
      modelId: 'openrouter/c-model',
      displayName: 'Model C',
      credentialId: 'mcr_or',
      enabled: true,
      priority: 30,
      tags: ['coding'],
    },
    {
      id: 'mdl_d',
      provider: 'openrouter',
      modelId: 'openrouter/d-model',
      displayName: 'Model D',
      credentialId: 'mcr_or',
      enabled: true,
      priority: 40,
      tags: ['coding'],
    },
  ]
}

test('startTaskRun demotes cooling models and callbacks record model health memory', async () => {
  const task = createTask({ prompt: 'Implement the coding feature and add tests' })
  const now = Date.now()
  const store = createModelPoolStore({
    task,
    credentials: [{ id: 'mcr_or', provider: 'openrouter', slot: 1, validationStatus: 'unknown' }],
    models: routingModels(),
    routing: { maxAttempts: 2, fallbackAcrossTags: false, attemptTimeoutSeconds: 300 },
    health: [
      {
        provider: 'openrouter',
        modelId: 'openrouter/a-model',
        slot: 1,
        successes: 0,
        failures: 2,
        consecutiveFailures: 2,
        lastOutcome: 'failed',
        lastReason: 'rate_limit',
        lastFailureAt: new Date(now - 60_000).toISOString(),
        cooldownUntil: new Date(now + 10 * 60 * 1000).toISOString(),
        updatedAt: new Date(now - 60_000).toISOString(),
      },
    ],
  })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })

  const started = await startTaskRun(store, github, task.id)
  assert.deepEqual(
    started.task.modelRouting.attempts.map((attempt) => attempt.modelId),
    ['openrouter/b-model', 'openrouter/c-model', 'openrouter/d-model', 'openrouter/a-model'],
  )

  const result = await applyExecutionCallback(store, {
    taskId: task.id,
    runId: started.run.id,
    status: 'completed',
    nonce: 'nonce-health-1',
    logs: [{ id: 'log_1', at: '2026-01-01T00:00:00.000Z', level: 'success', message: 'done' }],
    modelRouting: {
      selectedModel: 'openrouter/c-model',
      attempts: [
        {
          modelId: 'openrouter/b-model',
          provider: 'openrouter',
          outcome: 'failed',
          reason: 'rate_limit',
          detail: 'provider returned 429',
        },
        {
          modelId: 'openrouter/c-model',
          provider: 'openrouter',
          outcome: 'succeeded',
          reason: 'completed',
        },
      ],
    },
  })
  assert.equal(result.task.status, 'completed')

  const healthB = await store.getModelHealth({
    provider: 'openrouter',
    modelId: 'openrouter/b-model',
    slot: 1,
  })
  assert.equal(healthB.failures, 1)
  assert.equal(healthB.consecutiveFailures, 1)
  assert.equal(healthB.lastReason, 'rate_limit')
  assert.ok(Date.parse(healthB.cooldownUntil) > Date.now())
  const healthC = await store.getModelHealth({
    provider: 'openrouter',
    modelId: 'openrouter/c-model',
    slot: 1,
  })
  assert.equal(healthC.successes, 1)
  assert.equal(healthC.consecutiveFailures, 0)
  assert.equal(healthC.cooldownUntil, null)
  const healthA = await store.getModelHealth({
    provider: 'openrouter',
    modelId: 'openrouter/a-model',
    slot: 1,
  })
  assert.equal(healthA.failures, 2)
})

test('claimNextModelAttempt records failures, re-ranks candidates, is idempotent, and enforces the budget', async () => {
  const task = createTask({ prompt: 'Implement the coding feature and add tests' })
  const store = createModelPoolStore({
    task,
    credentials: [{ id: 'mcr_or', provider: 'openrouter', slot: 1, validationStatus: 'unknown' }],
    models: routingModels(),
    routing: { maxAttempts: 2, fallbackAcrossTags: false, attemptTimeoutSeconds: 600 },
  })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)
  const request = {
    taskId: task.id,
    runId: started.run.id,
    targetRepository: 'o/r',
  }

  // The precomputed plan starts with A and B, while the stored snapshot keeps
  // all four candidates for dynamic re-ranking.
  const context = await getRunnerContext(store, request)
  assert.deepEqual(
    context.modelPlan.attempts.map((attempt) => attempt.modelId),
    ['openrouter/a-model', 'openrouter/b-model', 'openrouter/c-model', 'openrouter/d-model'],
  )

  // Simulate another run marking B unhealthy while this run is in flight.
  await store.saveModelHealth({
    provider: 'openrouter',
    modelId: 'openrouter/b-model',
    slot: 1,
    successes: 0,
    failures: 1,
    consecutiveFailures: 1,
    lastOutcome: 'failed',
    lastReason: 'transient',
    lastFailureAt: new Date().toISOString(),
    cooldownUntil: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    updatedAt: new Date().toISOString(),
  })

  const failureA = {
    ...request,
    attemptedCount: 1,
    attempt: {
      modelId: 'openrouter/a-model',
      provider: 'openrouter',
      slot: 1,
      outcome: 'failed',
      reason: 'rate_limit',
      detail: 'provider returned 429',
    },
  }
  const first = await claimNextModelAttempt(store, failureA)
  assert.equal(first.done, false)
  assert.equal(first.attemptsUsed, 1)
  assert.equal(first.maxAttempts, 4)
  // C and D were outside the initial attempt list; C wins by priority.
  assert.equal(first.attempt.modelId, 'openrouter/c-model')
  assert.equal(first.attempt.slot, 1)

  const healthA = await store.getModelHealth({
    provider: 'openrouter',
    modelId: 'openrouter/a-model',
    slot: 1,
  })
  assert.equal(healthA.failures, 1)
  assert.equal(healthA.lastReason, 'rate_limit')
  assert.match(healthA.cooldownUntil, /^\d{4}-\d{2}-\d{2}T/)

  // A repeated request for the same failure must not double-record health.
  const replayed = await claimNextModelAttempt(store, failureA)
  assert.equal(replayed.attempt.modelId, 'openrouter/c-model')
  const healthAAgain = await store.getModelHealth({
    provider: 'openrouter',
    modelId: 'openrouter/a-model',
    slot: 1,
  })
  assert.equal(healthAAgain.failures, 1)

  const storedRouting = store.routingByRun.get(started.run.id)
  assert.equal(storedRouting.attempts[0].outcome, 'failed')
  assert.equal(storedRouting.attempts[0].modelId, 'openrouter/a-model')
  assert.equal(storedRouting.attempts[1].outcome, 'planned')

  const second = await claimNextModelAttempt(store, {
    ...request,
    attemptedCount: 2,
    attempt: {
      modelId: 'openrouter/c-model',
      provider: 'openrouter',
      slot: 1,
      outcome: 'failed',
      reason: 'timeout',
    },
  })
  assert.equal(second.done, false)
  assert.ok(second.attempt)
  assert.equal(second.attemptsUsed, 2)
  const healthC = await store.getModelHealth({
    provider: 'openrouter',
    modelId: 'openrouter/c-model',
    slot: 1,
  })
  assert.equal(healthC.failures, 1)
  assert.equal(healthC.lastReason, 'timeout')

  await assert.rejects(
    claimNextModelAttempt(store, {
      ...request,
      attemptedCount: 5,
      attempt: {
        modelId: 'openrouter/c-model',
        provider: 'openrouter',
        slot: 1,
        outcome: 'failed',
        reason: 'timeout',
      },
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'attempt_budget_exceeded')
      assert.equal(error.status, 409)
      return true
    },
  )

  await assert.rejects(
    claimNextModelAttempt(store, {
      ...request,
      attemptedCount: 1,
      attempt: {
        modelId: 'openrouter/unknown-model',
        provider: 'openrouter',
        slot: 1,
        outcome: 'failed',
        reason: 'timeout',
      },
    }),
    (error) => {
      assert.ok(error instanceof ExecutionRunnerError)
      assert.equal(error.code, 'invalid_runner_request')
      return true
    },
  )
})

test('claimNextModelAttempt does not retry earlier planned slots when a report was missed', async () => {
  const task = createTask({ prompt: 'Implement the coding feature and add tests' })
  const store = createModelPoolStore({
    task,
    credentials: [{ id: 'mcr_or', provider: 'openrouter', slot: 1, validationStatus: 'unknown' }],
    models: routingModels(),
    routing: { maxAttempts: 3, fallbackAcrossTags: false, attemptTimeoutSeconds: 600 },
  })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)
  const request = { taskId: task.id, runId: started.run.id, targetRepository: 'o/r' }

  // The hub missed the report for attempt 1 (model A) and receives attempt 2
  // (model B) only after the workflow fell back to the precomputed plan.
  const next = await claimNextModelAttempt(store, {
    ...request,
    attemptedCount: 2,
    attempt: {
      modelId: 'openrouter/b-model',
      provider: 'openrouter',
      slot: 1,
      outcome: 'failed',
      reason: 'transient',
    },
  })
  assert.equal(next.done, false)
  assert.equal(next.attempt.modelId, 'openrouter/c-model')
})

test('callbacks record health only for attempts not already reported by next-attempt', async () => {
  const task = createTask({ prompt: 'Implement the coding feature and add tests' })
  const store = createModelPoolStore({
    task,
    credentials: [{ id: 'mcr_or', provider: 'openrouter', slot: 1, validationStatus: 'unknown' }],
    models: routingModels(),
    routing: { maxAttempts: 2, fallbackAcrossTags: false, attemptTimeoutSeconds: 600 },
  })
  const github = createFakeGithub({ workflow: { id: '42', path: 'open-agent-hub.yml' } })
  const started = await startTaskRun(store, github, task.id)
  const request = { taskId: task.id, runId: started.run.id, targetRepository: 'o/r' }

  await claimNextModelAttempt(store, {
    ...request,
    attemptedCount: 1,
    attempt: {
      modelId: 'openrouter/a-model',
      provider: 'openrouter',
      slot: 1,
      outcome: 'failed',
      reason: 'transient',
    },
  })
  await applyExecutionCallback(store, {
    taskId: task.id,
    runId: started.run.id,
    status: 'failed',
    nonce: 'nonce-callback-dedupe',
    logs: [{ id: 'log_1', at: '2026-01-01T00:00:00.000Z', level: 'error', message: 'failed' }],
    modelRouting: {
      selectedModel: null,
      attempts: [
        {
          modelId: 'openrouter/a-model',
          provider: 'openrouter',
          outcome: 'failed',
          reason: 'transient',
        },
        {
          modelId: 'openrouter/c-model',
          provider: 'openrouter',
          outcome: 'failed',
          reason: 'rate_limit',
        },
      ],
    },
  })

  const healthA = await store.getModelHealth({
    provider: 'openrouter',
    modelId: 'openrouter/a-model',
    slot: 1,
  })
  assert.equal(healthA.failures, 1)
  const healthC = await store.getModelHealth({
    provider: 'openrouter',
    modelId: 'openrouter/c-model',
    slot: 1,
  })
  assert.equal(healthC.failures, 1)
  assert.equal(healthC.lastReason, 'rate_limit')
})
test('public runner avoids direct private output in Actions logs', () => {
  const workflow = readFileSync(new URL('../.github/workflows/open-agent-hub.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(workflow, /inputs\.target_repository/)
  assert.doesNotMatch(workflow, /\[opencode\].*bounded/)
  assert.doesNotMatch(workflow, /console\.log\(JSON\.stringify\(body\)\)/)
  assert.match(workflow, /checks-output\.txt" 2>&1/)
})
