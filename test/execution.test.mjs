import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  applyExecutionCallback,
  ExecutionRunnerError,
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
  assert.equal(github.calls.findWorkflow[0].owner, 'o')
  assert.equal(github.calls.findWorkflow[0].repo, 'r')
  assert.equal(github.calls.dispatchWorkflow.length, 1)
  assert.equal(github.calls.dispatchWorkflow[0].ref, PROJECT.defaultBranch)
  assert.equal(github.calls.dispatchWorkflow[0].workflowId, '42')
  assert.deepEqual(github.calls.dispatchWorkflow[0].inputs, {
    task_id: task.id,
    run_id: github.calls.dispatchWorkflow[0].inputs.run_id,
    branch: task.branchName,
    prompt: task.prompt,
    checks_command: PROJECT.checksCommand,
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

test('the workflow requires a provider API key for every provider and model', () => {
  const workflow = readFileSync(new URL('../workflows/open-agent-hub.yml', import.meta.url), 'utf8')
  const copy = readFileSync(
    new URL('../.github/workflows/open-agent-hub.yml', import.meta.url),
    'utf8',
  )
  assert.equal(copy, workflow)
  assert.equal(workflow.includes('opencode/*-free'), false)
  assert.equal(/keyless/i.test(workflow), false)
  assert.equal(/OPEN_AGENT_HUB_MODEL_KEY/.test(workflow), false)
  assert.equal(/vars\.OPEN_AGENT_HUB_MODEL\b/.test(workflow), false)
  assert.equal(/["'\s]opencode\//.test(workflow), false)
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_MODEL_CONFIGURED: \$\{\{ secrets\.OPEN_AGENT_HUB_MODEL_CONFIG \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_OPENROUTER_API_KEY: \$\{\{ secrets\.OPEN_AGENT_HUB_OPENROUTER_API_KEY \}\}/,
  )
  assert.match(
    workflow,
    /OPEN_AGENT_HUB_GEMINI_API_KEY: \$\{\{ secrets\.OPEN_AGENT_HUB_GEMINI_API_KEY \}\}/,
  )
  assert.match(workflow, /No active agent model is configured\. Save an OpenRouter or Google Gemini API key/)
  assert.match(workflow, /requires an OpenRouter API key saved in Open Agent Hub/)
  assert.match(workflow, /requires a Google Gemini API key saved in Open Agent Hub/)
  assert.match(workflow, /OpenCode Console is not supported as a provider/)
  assert.match(workflow, /export OPENROUTER_API_KEY="\$OPEN_AGENT_HUB_OPENROUTER_API_KEY"/)
  assert.match(workflow, /export GEMINI_API_KEY="\$OPEN_AGENT_HUB_GEMINI_API_KEY"/)
  assert.match(workflow, /export GOOGLE_GENERATIVE_AI_API_KEY="\$OPEN_AGENT_HUB_GEMINI_API_KEY"/)
  assert.match(workflow, /export GOOGLE_API_KEY="\$OPEN_AGENT_HUB_GEMINI_API_KEY"/)
  assert.match(workflow, /agent-error/)
  assert.match(workflow, /The model provider rejected the saved API key or its credits/)
  assert.match(workflow, /opencode run --standalone --auto --model "\$model"/)
  assert.match(workflow, /runUrl: `https:\/\/github\.com\/\$\{process\.env\.GITHUB_REPOSITORY\}/)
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
    branch: task.branchName,
    prompt: task.prompt,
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
