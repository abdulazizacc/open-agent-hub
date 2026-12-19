// Shared GitHub Actions execution runner logic.
//
// The DB store and the GitHub API adapter are injected so the Node server and
// the Cloudflare Worker can share this module. The Node server wires a
// SQLite-backed store (createExecutionStore in server/db.mjs) and a GitHub
// provider adapter; the Worker wires its own D1-backed store.

const CALLBACK_STATUSES = ['running', 'completed', 'failed', 'cancelled']
const LOG_LEVELS = ['info', 'success', 'warning', 'error']
const TEST_OUTCOMES = ['passed', 'failed', 'skipped']
const FILE_CHANGES = ['added', 'modified', 'deleted']

export class ExecutionRunnerError extends Error {
  constructor(code, message, status = 409) {
    super(message)
    this.name = 'ExecutionRunnerError'
    this.code = code
    this.status = status
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(record, keys) {
  const recordKeys = Object.keys(record)
  if (recordKeys.length !== keys.length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(record, key))
}

function createId(prefix) {
  const uuid =
    globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}_${uuid}`
}

function nowIso() {
  return new Date().toISOString()
}

export function parseRepositoryUrl(url) {
  if (typeof url !== 'string') return null
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  const parts = parsed.pathname.split('/').filter(Boolean)
  if (parts.length < 2) return null
  return { owner: parts[0], repo: parts[1] }
}

export function isTerminalStatus(status) {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

function isHttpsUrl(value) {
  if (typeof value !== 'string') return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function validateLogEntry(log, index) {
  if (!isRecord(log)) {
    throw new ExecutionRunnerError('invalid_callback', `Log entry ${index} must be an object.`)
  }
  if (
    typeof log.id !== 'string' ||
    !log.id ||
    typeof log.at !== 'string' ||
    !LOG_LEVELS.includes(log.level) ||
    typeof log.message !== 'string'
  ) {
    throw new ExecutionRunnerError(
      'invalid_callback',
      `Log entry ${index} needs string id/at/message and a level of info, success, warning, or error.`,
    )
  }
}

function validateTestEntry(test, index) {
  if (!isRecord(test)) {
    throw new ExecutionRunnerError('invalid_callback', `Test entry ${index} must be an object.`)
  }
  if (
    typeof test.id !== 'string' ||
    !test.id ||
    typeof test.name !== 'string' ||
    !TEST_OUTCOMES.includes(test.outcome)
  ) {
    throw new ExecutionRunnerError(
      'invalid_callback',
      `Test entry ${index} needs string id/name and an outcome of passed, failed, or skipped.`,
    )
  }
}

function validateChangedFile(file, index) {
  if (!isRecord(file)) {
    throw new ExecutionRunnerError('invalid_callback', `Changed file ${index} must be an object.`)
  }
  if (typeof file.path !== 'string' || !file.path || !FILE_CHANGES.includes(file.change)) {
    throw new ExecutionRunnerError(
      'invalid_callback',
      `Changed file ${index} needs a path and a change of added, modified, or deleted.`,
    )
  }
}

export function validateExecutionCallbackPayload(payload) {
  if (!isRecord(payload)) {
    throw new ExecutionRunnerError('invalid_callback', 'Execution callback payload must be an object.')
  }
  const allowed = [
    'taskId',
    'runId',
    'status',
    'logs',
    'tests',
    'changedFiles',
    'pullRequest',
    'error',
    'nonce',
    'runUrl',
  ]
  for (const key of Object.keys(payload)) {
    if (!allowed.includes(key)) {
      throw new ExecutionRunnerError(
        'invalid_callback',
        'Execution callback payload has unexpected or missing fields.',
      )
    }
  }
  for (const key of ['taskId', 'runId', 'status', 'nonce']) {
    if (!Object.prototype.hasOwnProperty.call(payload, key)) {
      throw new ExecutionRunnerError(
        'invalid_callback',
        'Execution callback payload has unexpected or missing fields.',
      )
    }
  }
  if (!CALLBACK_STATUSES.includes(payload.status)) {
    throw new ExecutionRunnerError(
      'invalid_callback',
      `Status must be one of ${CALLBACK_STATUSES.join(', ')}.`,
    )
  }
  if (payload.logs !== undefined) {
    if (!Array.isArray(payload.logs)) {
      throw new ExecutionRunnerError('invalid_callback', 'logs must be an array.')
    }
    payload.logs.forEach(validateLogEntry)
  }
  if (payload.tests !== undefined) {
    if (!Array.isArray(payload.tests)) {
      throw new ExecutionRunnerError('invalid_callback', 'tests must be an array.')
    }
    payload.tests.forEach(validateTestEntry)
  }
  if (payload.changedFiles !== undefined) {
    if (!Array.isArray(payload.changedFiles)) {
      throw new ExecutionRunnerError('invalid_callback', 'changedFiles must be an array.')
    }
    payload.changedFiles.forEach(validateChangedFile)
  }
  if (payload.pullRequest !== undefined) {
    if (!isRecord(payload.pullRequest) || typeof payload.pullRequest.url !== 'string') {
      throw new ExecutionRunnerError(
        'invalid_callback',
        'pullRequest must be an object with a url string.',
      )
    }
  }
  if (payload.error !== undefined && typeof payload.error !== 'string') {
    throw new ExecutionRunnerError('invalid_callback', 'error must be a string.')
  }
  if (payload.runUrl !== undefined && !isHttpsUrl(payload.runUrl)) {
    throw new ExecutionRunnerError(
      'invalid_callback',
      'runUrl must be an https URL.',
    )
  }
}

export async function startTaskRun(store, github, taskId) {
  const task = await store.getTask(taskId)
  if (!task) {
    throw new ExecutionRunnerError('task_not_found', 'Task not found.', 404)
  }
  if (task.status !== 'queued') {
    throw new ExecutionRunnerError(
      'task_not_runnable',
      'Only queued tasks can start a run.',
      409,
    )
  }
  const project = await store.getProject(task.projectId)
  if (!project) {
    throw new ExecutionRunnerError('project_not_found', 'Project not found.', 404)
  }
  const connection = await store.getGitHubConnection()
  if (!connection) {
    throw new ExecutionRunnerError(
      'github_not_connected',
      'Connect the GitHub App before starting a run.',
      503,
    )
  }
  const repository = parseRepositoryUrl(project.repositoryUrl)
  if (!repository) {
    throw new ExecutionRunnerError(
      'invalid_repository_url',
      'Project repository URL is invalid.',
      400,
    )
  }
  const workflow = await github.findWorkflow({ owner: repository.owner, repo: repository.repo })
  if (!workflow) {
    throw new ExecutionRunnerError(
      'github_actions_workflow_missing',
      'The open-agent-hub GitHub Actions workflow is missing from the project repository.',
      404,
    )
  }

  const now = nowIso()
  const run = {
    id: createId('run'),
    taskId: task.id,
    repositoryUrl: project.repositoryUrl,
    branchName: task.branchName,
    status: 'running',
    workflowId: String(workflow.id),
    workflowName: workflow.path,
    createdAt: now,
    updatedAt: now,
  }
  await store.insertExecutionRun(run)

  const inputs = {
    task_id: task.id,
    run_id: run.id,
    branch: task.branchName,
    prompt: task.prompt,
  }
  // GitHub rejects an empty value for a required dispatch input, so the
  // optional checks command is only sent when the project defines one.
  if (typeof project.checksCommand === 'string' && project.checksCommand.trim()) {
    inputs.checks_command = project.checksCommand
  }
  let dispatch
  try {
    dispatch = await github.dispatchWorkflow({
      owner: repository.owner,
      repo: repository.repo,
      workflowId: workflow.id,
      ref: project.defaultBranch,
      inputs,
    })
  } catch (error) {
    await store.updateExecutionRun(run.id, {
      status: 'failed',
      updatedAt: nowIso(),
      runUrl: null,
    })
    const code = typeof error?.code === 'string' ? error.code : ''
    if (code === 'github_actions_forbidden') {
      throw new ExecutionRunnerError(
        'workflow_dispatch_forbidden',
        'GitHub rejected the workflow dispatch. The GitHub App installation needs the Actions read and write permission.',
        502,
      )
    }
    if (code === 'github_actions_workflow_missing') {
      throw new ExecutionRunnerError(
        'github_actions_workflow_missing',
        'The workflow or default branch could not be found in the project repository.',
        404,
      )
    }
    if (code === 'github_actions_dispatch_rejected') {
      throw new ExecutionRunnerError(
        'workflow_dispatch_rejected',
        'GitHub rejected the workflow dispatch. Check the workflow inputs and project default branch.',
        502,
      )
    }
    throw new ExecutionRunnerError(
      'workflow_dispatch_failed',
      'Could not dispatch the GitHub Actions workflow.',
      502,
    )
  }
  if (!dispatch) {
    await store.updateExecutionRun(run.id, {
      status: 'failed',
      updatedAt: nowIso(),
      runUrl: null,
    })
    throw new ExecutionRunnerError(
      'workflow_dispatch_failed',
      'Could not dispatch the GitHub Actions workflow.',
      502,
    )
  }

  run.runUrl = typeof dispatch.htmlUrl === 'string' && dispatch.htmlUrl ? dispatch.htmlUrl : null
  run.updatedAt = nowIso()
  await store.updateExecutionRun(run.id, {
    status: run.status,
    updatedAt: run.updatedAt,
    runUrl: run.runUrl,
  })
  await store.setTaskResult(task.id, {
    status: 'running',
    updatedAt: now,
    runUrl: run.runUrl,
    logs: [
      {
        id: createId('log'),
        at: now,
        level: 'info',
        message: run.runUrl
          ? `Task started for ${project.name}. Waiting for the GitHub Actions workflow.`
          : `Task dispatched for ${project.name}. The workflow run link appears when GitHub reports it.`,
      },
    ],
  })

  return { run: await store.getExecutionRun(run.id), task: await store.getTask(task.id) }
}

export async function applyExecutionCallback(store, payload) {
  validateExecutionCallbackPayload(payload)

  const task = await store.getTask(payload.taskId)
  if (!task) {
    throw new ExecutionRunnerError('task_not_found', 'Task not found.', 404)
  }
  const run = await store.getExecutionRun(payload.runId)
  if (!run) {
    throw new ExecutionRunnerError('run_not_found', 'Execution run not found.', 404)
  }
  if (run.taskId !== task.id) {
    throw new ExecutionRunnerError('run_task_mismatch', 'The run does not belong to this task.', 409)
  }
  const project = await store.getProject(task.projectId)
  if (!project) {
    throw new ExecutionRunnerError('project_not_found', 'Project not found.', 404)
  }
  if (run.repositoryUrl !== project.repositoryUrl) {
    throw new ExecutionRunnerError(
      'repository_mismatch',
      'The run repository does not match the task project repository.',
      409,
    )
  }
  if (!await store.claimExecutionCallbackNonce(payload.nonce)) {
    throw new ExecutionRunnerError('callback_replay', 'This execution callback was already used.', 409)
  }
  if (run.status !== 'running') {
    throw new ExecutionRunnerError(
      'run_already_finished',
      'The execution run has already finished.',
      409,
    )
  }
  if (task.status !== 'running') {
    throw new ExecutionRunnerError(
      'task_not_running',
      'The task is not running.',
      409,
    )
  }

  const logs = Array.isArray(payload.logs) ? payload.logs : task.logs
  const tests = Array.isArray(payload.tests) ? payload.tests : task.tests
  const changedFiles = Array.isArray(payload.changedFiles) ? payload.changedFiles : task.changedFiles
  let pullRequest = task.pullRequest
  if (payload.pullRequest !== undefined) {
    pullRequest = payload.pullRequest
  }
  let errorMessage = task.errorMessage
  if (typeof payload.error === 'string' && payload.error.length > 0) {
    errorMessage = payload.error
  }

  const now = nowIso()
  const callbackRunUrl = typeof payload.runUrl === 'string' ? payload.runUrl : null
  const runUrl = callbackRunUrl ?? run.runUrl ?? task.runUrl ?? null
  await store.setTaskResult(task.id, {
    status: payload.status,
    updatedAt: now,
    runUrl,
    pullRequest,
    errorMessage,
    logs,
    tests,
    changedFiles,
  })

  const runPatch = {
    status: payload.status,
    updatedAt: now,
    runUrl,
    pullRequest: payload.pullRequest !== undefined ? payload.pullRequest : run.pullRequest,
  }
  await store.updateExecutionRun(run.id, runPatch)

  return { task: await store.getTask(task.id) }
}

export async function getTaskRun(store, taskId) {
  const task = await store.getTask(taskId)
  if (!task) return null
  const runs = await store.listExecutionRuns(taskId)
  const run = runs.length > 0 ? runs[runs.length - 1] : null
  return { task, run }
}

export function isOpenAgentHubWorkflow(workflow) {
  if (!workflow || typeof workflow.path !== 'string') return false
  return (
    workflow.path === '.github/workflows/open-agent-hub.yml' ||
    workflow.path === 'open-agent-hub.yml'
  )
}

export function createExecutionGithubAdapter(provider) {
  return {
    async findWorkflow({ owner, repo }) {
      const workflows = await provider.listWorkflows({ owner, repo })
      if (!Array.isArray(workflows)) return null
      return workflows.find((workflow) => isOpenAgentHubWorkflow(workflow)) || null
    },
    async dispatchWorkflow({ owner, repo, workflowId, ref, inputs }) {
      return provider.dispatchWorkflow({ owner, repo, workflowId, ref, inputs })
    },
  }
}
