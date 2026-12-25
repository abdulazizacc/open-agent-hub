// Shared GitHub Actions execution runner logic.
//
// The DB store and the GitHub API adapter are injected so the Node server and
// the Cloudflare Worker can share this module. The Node server wires a
// SQLite-backed store (createExecutionStore in server/db.mjs) and a GitHub
// provider adapter; the Worker wires its own D1-backed store.

import {
  buildRoutingPlan,
  describeEmptyRoutingPlan,
  MAX_ATTEMPTS_LIMIT,
  MAX_ATTEMPT_TIMEOUT_SECONDS,
  MAX_PLAN_CANDIDATES,
  MAX_TOTAL_ATTEMPT_SECONDS,
  MIN_ATTEMPT_TIMEOUT_SECONDS,
  orderRoutingCandidates,
} from './model-router.mjs'
import { applyModelHealthOutcome } from './model-health.mjs'
import {
  getModelProvider,
  isValidCredentialSlot,
  isValidModelForProvider,
} from './model-providers.mjs'
import {
  isValidGitBranchName,
  isValidRunnerIdentifier,
  parseRepositoryCoordinates,
  parseRepositoryUrl,
  resolveRunnerConfig,
} from './repository-policy.mjs'

export { parseRepositoryUrl } from './repository-policy.mjs'

const CALLBACK_STATUSES = ['running', 'completed', 'failed', 'cancelled']
const LOG_LEVELS = ['info', 'success', 'warning', 'error']
const TEST_OUTCOMES = ['passed', 'failed', 'skipped']
const FILE_CHANGES = ['added', 'modified', 'deleted']
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,219}$/
const PROVIDER_ID_PATTERN = /^[a-z0-9_-]{1,40}$/
const ATTEMPT_OUTCOMES = ['succeeded', 'failed', 'skipped', 'planned']
const ATTEMPT_REASON_PATTERN = /^[A-Za-z0-9_.:-]{1,80}$/
const PLAN_REASON_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:, -]{0,79}$/
const RUNNER_REQUEST_KEYS = ['taskId', 'runId', 'targetRepository']
const MODEL_PLAN_KEYS = ['attempts', 'maxAttempts', 'timeoutSeconds']
const PLAN_ATTEMPT_KEYS = ['modelId', 'provider', 'slot', 'displayName', 'reason']
const PLAN_CANDIDATE_KEYS = [
  'modelId',
  'provider',
  'slot',
  'displayName',
  'reason',
  'priority',
  'matched',
]
const STORED_PLAN_KEYS = ['candidates', 'maxAttempts', 'timeoutSeconds']
const NEXT_ATTEMPT_REQUEST_KEYS = ['attemptedCount', 'attempt']
const NEXT_ATTEMPT_KEYS = ['modelId', 'provider', 'slot', 'outcome', 'reason', 'detail']
const PREFLIGHT_RESULT_KEYS = ['provider', 'slot', 'status', 'modelIds', 'complete', 'suggestions']

export class ExecutionRunnerError extends Error {
  constructor(code, message, status = 409) {
    super(message)
    this.name = 'ExecutionRunnerError'
    this.code = code
    this.status = status
  }
}

// A catalog is evidence only when the provider says it is complete.  Runner
// outages, pagination, malformed payloads and rate limits deliberately leave
// the existing plan untouched.
export function evaluateCatalogPreflight(plan, results) {
  const safe = Array.isArray(results) ? results : []
  const byCredential = new Map(safe.map((entry) => [`${entry.provider}|${entry.slot}`, entry]))
  const skipped = []
  const eligible = []
  for (const candidate of plan?.candidates ?? []) {
    const result = byCredential.get(`${candidate.provider}|${candidate.slot}`)
    const authoritative = result && result.status === 'ok' && result.complete === true && Array.isArray(result.modelIds)
    if (authoritative && !result.modelIds.includes(candidate.modelId)) {
      skipped.push({ ...candidate, outcome: 'skipped', reason: 'model_not_in_catalog' })
    } else eligible.push(candidate)
  }
  return { eligible, skipped, results: safe.map((entry) => ({
    provider: entry.provider, slot: entry.slot, status: entry.status,
    complete: entry.complete === true, modelIds: Array.isArray(entry.modelIds) ? entry.modelIds.slice(0, 5000) : [],
    ...(Array.isArray(entry.suggestions) ? { suggestions: entry.suggestions.slice(0, 20) } : {}),
  })) }
}

export function validateCatalogPreflightPayload(payload) {
  if (!isRecord(payload) || !Array.isArray(payload.results) || payload.results.length > 30) {
    throw new ExecutionRunnerError('invalid_runner_request', 'Catalog preflight results must be an array.', 400)
  }
  return payload.results.map((entry) => {
    if (!isRecord(entry) || !hasOnlyAllowedKeys(entry, PREFLIGHT_RESULT_KEYS) ||
      typeof entry.provider !== 'string' || !PROVIDER_ID_PATTERN.test(entry.provider) ||
      !isValidCredentialSlot(entry.slot) || !['ok', 'timeout', 'rate_limited', 'incomplete', 'invalid'].includes(entry.status)) {
      throw new ExecutionRunnerError('invalid_runner_request', 'Invalid catalog preflight result.', 400)
    }
    return { provider: entry.provider, slot: entry.slot, status: entry.status,
      complete: entry.complete === true, modelIds: Array.isArray(entry.modelIds) ? entry.modelIds.filter((id) => typeof id === 'string' && MODEL_ID_PATTERN.test(id)).slice(0, 5000) : [],
      suggestions: Array.isArray(entry.suggestions) ? entry.suggestions.filter((id) => typeof id === 'string' && MODEL_ID_PATTERN.test(id)).slice(0, 20) : [] }
  })
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyAllowedKeys(record, keys) {
  return Object.keys(record).every((key) => keys.includes(key))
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

function validateModelRouting(routing) {
  if (!isRecord(routing)) {
    throw new ExecutionRunnerError('invalid_callback', 'modelRouting must be an object.')
  }
  if (!hasOnlyAllowedKeys(routing, ['selectedModel', 'attempts'])) {
    throw new ExecutionRunnerError(
      'invalid_callback',
      'modelRouting contains an unsupported field.',
    )
  }
  if (
    routing.selectedModel !== null &&
    routing.selectedModel !== undefined &&
    (typeof routing.selectedModel !== 'string' ||
      !MODEL_ID_PATTERN.test(routing.selectedModel))
  ) {
    throw new ExecutionRunnerError('invalid_callback', 'modelRouting.selectedModel is invalid.')
  }
  if (!Array.isArray(routing.attempts) || routing.attempts.length > 10) {
    throw new ExecutionRunnerError(
      'invalid_callback',
      'modelRouting.attempts must be an array of at most 10 attempts.',
    )
  }
  routing.attempts.forEach((attempt, index) => {
    if (!isRecord(attempt)) {
      throw new ExecutionRunnerError(
        'invalid_callback',
        `modelRouting attempt ${index} must be an object.`,
      )
    }
    if (!hasOnlyAllowedKeys(attempt, ['modelId', 'provider', 'outcome', 'reason', 'detail'])) {
      throw new ExecutionRunnerError(
        'invalid_callback',
        `modelRouting attempt ${index} contains an unsupported field.`,
      )
    }
    if (typeof attempt.modelId !== 'string' || !MODEL_ID_PATTERN.test(attempt.modelId)) {
      throw new ExecutionRunnerError(
        'invalid_callback',
        `modelRouting attempt ${index} has an invalid modelId.`,
      )
    }
    if (
      typeof attempt.provider !== 'string' ||
      !PROVIDER_ID_PATTERN.test(attempt.provider)
    ) {
      throw new ExecutionRunnerError(
        'invalid_callback',
        `modelRouting attempt ${index} has an invalid provider.`,
      )
    }
    if (!ATTEMPT_OUTCOMES.includes(attempt.outcome)) {
      throw new ExecutionRunnerError(
        'invalid_callback',
        `modelRouting attempt ${index} has an invalid outcome.`,
      )
    }
    if (
      attempt.reason !== undefined &&
      (typeof attempt.reason !== 'string' || !ATTEMPT_REASON_PATTERN.test(attempt.reason))
    ) {
      throw new ExecutionRunnerError(
        'invalid_callback',
        `modelRouting attempt ${index} has an invalid reason.`,
      )
    }
    if (
      attempt.detail !== undefined &&
      (typeof attempt.detail !== 'string' ||
        !attempt.detail.trim() ||
        attempt.detail.length > 600 ||
        /[\u0000-\u001f\u007f]/.test(attempt.detail))
    ) {
      throw new ExecutionRunnerError(
        'invalid_callback',
        `modelRouting attempt ${index} has an invalid detail.`,
      )
    }
  })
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
    'modelRouting',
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
  if (!isValidRunnerIdentifier(payload.taskId) || !isValidRunnerIdentifier(payload.runId)) {
    throw new ExecutionRunnerError(
      'invalid_callback',
      'Execution callback taskId and runId must be valid identifiers.',
    )
  }
  if (
    typeof payload.nonce !== 'string' ||
    payload.nonce.length < 1 ||
    payload.nonce.length > 500 ||
    /[\u0000-\u001f\u007f]/.test(payload.nonce)
  ) {
    throw new ExecutionRunnerError(
      'invalid_callback',
      'Execution callback nonce must be a valid string.',
    )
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
  if (payload.modelRouting !== undefined) {
    validateModelRouting(payload.modelRouting)
  }
}

function resolveExecutionRunnerConfig(github, config = {}) {
  try {
    return resolveRunnerConfig({
      repository: config.runnerRepository ?? github?.runnerRepository,
      ref: config.runnerRef ?? github?.runnerRef,
    })
  } catch (error) {
    throw new ExecutionRunnerError(
      'invalid_runner_config',
      error instanceof Error
        ? error.message
        : 'Execution runner configuration is invalid.',
      500,
    )
  }
}

export async function startTaskRun(store, github, taskId, config = {}) {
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
  const target = parseRepositoryUrl(project.repositoryUrl)
  if (!target) {
    throw new ExecutionRunnerError(
      'invalid_repository_url',
      'Project repository URL is invalid.',
      400,
    )
  }
  if (!isValidGitBranchName(task.branchName)) {
    throw new ExecutionRunnerError(
      'invalid_branch_name',
      'The task branch name is invalid.',
      400,
    )
  }
  if (!isValidGitBranchName(project.defaultBranch)) {
    throw new ExecutionRunnerError(
      'invalid_default_branch',
      'The project default branch is invalid.',
      400,
    )
  }
  const runner = resolveExecutionRunnerConfig(github, config)
  const workflow = await github.findWorkflow({ owner: runner.owner, repo: runner.repo })
  if (!workflow) {
    throw new ExecutionRunnerError(
      'github_actions_workflow_missing',
      'The open-agent-hub GitHub Actions workflow is missing from the runner repository.',
      404,
    )
  }

  // Custom stores without model pool support keep the legacy dispatch shape.
  let routingPlan = null
  if (typeof store.listAgentModels === 'function') {
    const routing =
      typeof store.getAgentRouting === 'function' ? await store.getAgentRouting() : null
    const models = await store.listAgentModels()
    const credentials =
      typeof store.listModelCredentials === 'function' ? await store.listModelCredentials() : []
    const legacyConfig =
      typeof store.getAgentConfig === 'function' ? await store.getAgentConfig() : null
    const health =
      typeof store.listModelHealth === 'function' ? await store.listModelHealth() : []
    routingPlan = buildRoutingPlan({
      models,
      credentials,
      routing,
      prompt: task.prompt,
      legacyConfig,
      health,
      now: Date.now(),
    })
    if (routingPlan.attempts.length === 0) {
      throw new ExecutionRunnerError(
        'model_pool_empty',
        describeEmptyRoutingPlan(routingPlan),
        409,
      )
    }
  }

  const now = nowIso()
  const run = {
    id: createId('run'),
    taskId: task.id,
    conversationId: task.conversationId ?? null,
    repositoryUrl: project.repositoryUrl,
    branchName: task.branchName,
    status: 'running',
    workflowId: String(workflow.id),
    workflowName: workflow.path,
    createdAt: now,
    updatedAt: now,
  }
  await store.insertExecutionRun(run)

  if (task.conversationId && typeof store.noteTaskRun === 'function') {
    await store.noteTaskRun(task.id, run.id)
  }

  // Snapshot the dynamically built plan for this run. Model-pool or routing
  // changes made later only affect newly started runs, never this executing run.
  let plannedRouting = null
  if (routingPlan) {
    const fullPlan = {
      candidates: routingPlan.candidates.slice(0, MAX_PLAN_CANDIDATES).map((candidate) => ({
        modelId: candidate.modelId,
        provider: candidate.provider,
        slot: candidate.slot,
        displayName: candidate.displayName,
        reason: candidate.reason,
        priority: candidate.priority,
        matched: candidate.matched,
      })),
      maxAttempts: Math.min(routingPlan.maxAttempts, routingPlan.attempts.length),
      timeoutSeconds: routingPlan.timeoutSeconds,
    }
    plannedRouting = {
      selectedModel: null,
      attempts: routingPlan.attempts.map((attempt) => ({
        modelId: attempt.modelId,
        provider: attempt.provider,
        outcome: 'planned',
        reason: attempt.reason,
      })),
    }
    if (typeof store.setExecutionRunRouting === 'function') {
      await store.setExecutionRunRouting(run.id, plannedRouting)
    }
    await store.setExecutionRunPlan?.(run.id, fullPlan)
  }

  // The central runner fetches prompt, checks, branch, and model plan from the
  // hub API using the per-run IDs, so dispatch inputs stay minimal.
  const inputs = {
    task_id: task.id,
    run_id: run.id,
  }
  let dispatch
  try {
    dispatch = await github.dispatchWorkflow({
      owner: runner.owner,
      repo: runner.repo,
      workflowId: workflow.id,
      ref: runner.ref,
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
        'The workflow or ref could not be found in the runner repository.',
        404,
      )
    }
    if (code === 'github_actions_dispatch_rejected') {
      throw new ExecutionRunnerError(
        'workflow_dispatch_rejected',
        'GitHub rejected the workflow dispatch. Check the workflow inputs and runner ref.',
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
  const planNote =
    routingPlan && routingPlan.attempts.length > 0
      ? ` Planned model order: ${routingPlan.attempts.map((attempt) => attempt.modelId).join(' -> ')}.`
      : ''
  await store.setTaskResult(task.id, {
    status: 'running',
    updatedAt: now,
    runUrl: run.runUrl,
    logs: [
      {
        id: createId('log'),
        at: now,
        level: 'info',
        message:
          (run.runUrl
            ? `Task started for ${project.name}. Waiting for the GitHub Actions workflow.`
            : `Task dispatched for ${project.name}. The workflow run link appears when GitHub reports it.`) +
          planNote,
      },
    ],
  })

  const storedRun = await store.getExecutionRun(run.id)
  if (storedRun && plannedRouting && !storedRun.modelRouting) {
    storedRun.modelRouting = plannedRouting
  }
  return { run: storedRun, task: await store.getTask(task.id) }
}

export function validateRunnerRequestPayload(payload) {
  if (!isRecord(payload)) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'Execution runner request must be an object.',
      400,
    )
  }
  if (!hasOnlyAllowedKeys(payload, RUNNER_REQUEST_KEYS)) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'Execution runner request contains an unsupported field.',
      400,
    )
  }
  for (const key of ['taskId', 'runId']) {
    if (!Object.prototype.hasOwnProperty.call(payload, key)) {
      throw new ExecutionRunnerError(
        'invalid_runner_request',
        'Execution runner request is missing required fields.',
        400,
      )
    }
  }
  if (
    !isValidRunnerIdentifier(payload.taskId) ||
    !isValidRunnerIdentifier(payload.runId)
  ) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'Execution runner taskId or runId is invalid.',
      400,
    )
  }
  const target = payload.targetRepository === undefined ? null : parseRepositoryCoordinates(payload.targetRepository)
  if (payload.targetRepository !== undefined && !target) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'Execution runner targetRepository is invalid.',
      400,
    )
  }
  return {
    taskId: payload.taskId,
    runId: payload.runId,
    targetRepository: target?.fullName ?? null,
  }
}

async function loadRunnerTargetContext(store, input) {
  const request = validateRunnerRequestPayload(input)
  const task = await store.getTask(request.taskId)
  if (!task) {
    throw new ExecutionRunnerError('task_not_found', 'Task not found.', 404)
  }
  const run = await store.getExecutionRun(request.runId)
  if (!run) {
    throw new ExecutionRunnerError('run_not_found', 'Execution run not found.', 404)
  }
  if (run.taskId !== task.id) {
    throw new ExecutionRunnerError(
      'run_task_mismatch',
      'The run does not belong to this task.',
      409,
    )
  }
  const project = await store.getProject(task.projectId)
  if (!project) {
    throw new ExecutionRunnerError('project_not_found', 'Project not found.', 404)
  }
  const repository = parseRepositoryUrl(project.repositoryUrl)
  if (!repository) {
    throw new ExecutionRunnerError(
      'invalid_repository_url',
      'Project repository URL is invalid.',
      400,
    )
  }
  const allowedTarget = `${repository.owner}/${repository.repo}`
  if (request.targetRepository !== null && request.targetRepository !== allowedTarget) {
    throw new ExecutionRunnerError(
      'target_repository_not_allowed',
      'The target repository is not allowed for this run.',
      403,
    )
  }
  if (run.repositoryUrl !== project.repositoryUrl) {
    throw new ExecutionRunnerError(
      'repository_mismatch',
      'The run repository does not match the task project repository.',
      409,
    )
  }
  if (run.status !== 'running' || task.status !== 'running') {
    throw new ExecutionRunnerError(
      'run_not_running',
      'The execution run is not running.',
      409,
    )
  }
  if (task.branchName !== run.branchName) {
    throw new ExecutionRunnerError(
      'branch_mismatch',
      'The run branch does not match the task branch.',
      409,
    )
  }
  if (!isValidGitBranchName(task.branchName)) {
    throw new ExecutionRunnerError(
      'invalid_branch_name',
      'The task branch name is invalid.',
      409,
    )
  }
  if (!isValidGitBranchName(project.defaultBranch)) {
    throw new ExecutionRunnerError(
      'invalid_default_branch',
      'The project default branch is invalid.',
      409,
    )
  }
  return {
    task,
    run,
    project,
    owner: repository.owner,
    repo: repository.repo,
    targetRepository: allowedTarget,
    branchName: task.branchName,
    defaultBranch: project.defaultBranch,
  }
}

function validatePlanIdentity(attempt) {
  if (!isRecord(attempt)) return null
  if (typeof attempt.modelId !== 'string' || !MODEL_ID_PATTERN.test(attempt.modelId)) {
    return null
  }
  if (
    typeof attempt.provider !== 'string' ||
    !PROVIDER_ID_PATTERN.test(attempt.provider)
  ) {
    return null
  }
  const provider = getModelProvider(attempt.provider)
  if (!provider || provider.id !== attempt.provider) return null
  if (!isValidModelForProvider(attempt.provider, attempt.modelId)) return null
  if (!isValidCredentialSlot(attempt.slot)) return null
  if (
    typeof attempt.displayName !== 'string' ||
    !attempt.displayName.trim() ||
    attempt.displayName.length > 220 ||
    /[\u0000-\u001f\u007f]/.test(attempt.displayName)
  ) {
    return null
  }
  if (typeof attempt.reason !== 'string' || !PLAN_REASON_PATTERN.test(attempt.reason)) {
    return null
  }
  return {
    modelId: attempt.modelId,
    provider: attempt.provider,
    slot: attempt.slot,
    displayName: attempt.displayName,
    reason: attempt.reason,
  }
}

function validateStoredModelPlan(plan) {
  if (!isRecord(plan)) return null
  const hasCandidates = Object.prototype.hasOwnProperty.call(plan, 'candidates')
  if (hasCandidates) {
    if (!hasOnlyAllowedKeys(plan, STORED_PLAN_KEYS)) return null
    for (const key of STORED_PLAN_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(plan, key)) return null
    }
    if (
      !Array.isArray(plan.candidates) ||
      plan.candidates.length < 1 ||
      plan.candidates.length > MAX_PLAN_CANDIDATES
    ) {
      return null
    }
    if (
      !Number.isInteger(plan.maxAttempts) ||
      plan.maxAttempts < 1 ||
      plan.maxAttempts > MAX_ATTEMPTS_LIMIT ||
      plan.maxAttempts > plan.candidates.length
    ) {
      return null
    }
    if (
      !Number.isInteger(plan.timeoutSeconds) ||
      plan.timeoutSeconds < MIN_ATTEMPT_TIMEOUT_SECONDS ||
      plan.timeoutSeconds > MAX_ATTEMPT_TIMEOUT_SECONDS
    ) {
      return null
    }
    const candidates = []
    for (const candidate of plan.candidates) {
      if (!isRecord(candidate)) return null
      if (!hasOnlyAllowedKeys(candidate, PLAN_CANDIDATE_KEYS)) return null
      for (const key of PLAN_CANDIDATE_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(candidate, key)) return null
      }
      const identity = validatePlanIdentity(candidate)
      if (!identity) return null
      if (
        !Number.isInteger(candidate.priority) ||
        candidate.priority < 0 ||
        candidate.priority > 9999
      ) {
        return null
      }
      if (typeof candidate.matched !== 'boolean') return null
      candidates.push({
        ...identity,
        priority: candidate.priority,
        matched: candidate.matched,
      })
    }
    return {
      candidates,
      maxAttempts: plan.maxAttempts,
      timeoutSeconds: plan.timeoutSeconds,
    }
  }

  // Backward compatibility for runs that stored the older snapshot shape
  // before dynamic next-attempt routing was deployed.
  if (!hasOnlyAllowedKeys(plan, MODEL_PLAN_KEYS)) return null
  for (const key of MODEL_PLAN_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(plan, key)) return null
  }
  if (
    !Array.isArray(plan.attempts) ||
    plan.attempts.length < 1 ||
    plan.attempts.length > MAX_ATTEMPTS_LIMIT
  ) {
    return null
  }
  if (
    !Number.isInteger(plan.maxAttempts) ||
    plan.maxAttempts < 1 ||
    plan.maxAttempts > plan.attempts.length
  ) {
    return null
  }
  if (
    !Number.isInteger(plan.timeoutSeconds) ||
    plan.timeoutSeconds < MIN_ATTEMPT_TIMEOUT_SECONDS ||
    plan.timeoutSeconds > MAX_ATTEMPT_TIMEOUT_SECONDS
  ) {
    return null
  }
  const candidates = []
  for (const attempt of plan.attempts) {
    if (!isRecord(attempt)) return null
    if (!hasOnlyAllowedKeys(attempt, PLAN_ATTEMPT_KEYS)) return null
    for (const key of PLAN_ATTEMPT_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(attempt, key)) return null
    }
    const identity = validatePlanIdentity(attempt)
    if (!identity) return null
    candidates.push({
      ...identity,
      priority: 100,
      matched: identity.reason !== 'priority fallback',
    })
  }
  return {
    candidates: candidates.slice(0, plan.maxAttempts),
    maxAttempts: plan.maxAttempts,
    timeoutSeconds: plan.timeoutSeconds,
  }
}

function toRunnerModelPlan(plan) {
  return {
    attempts: plan.candidates.slice(0, plan.maxAttempts).map((candidate) => ({
      modelId: candidate.modelId,
      provider: candidate.provider,
      slot: candidate.slot,
      displayName: candidate.displayName,
      reason: candidate.reason,
    })),
    maxAttempts: plan.maxAttempts,
    timeoutSeconds: plan.timeoutSeconds,
  }
}

export async function getRunnerContext(store, input, _config = {}) {
  const context = await loadRunnerTargetContext(store, input)
  let prompt = context.task.prompt
  if (context.task.conversationId && typeof store.listConversationMessages === 'function') {
    const messages = await store.listConversationMessages(context.task.conversationId)
    const currentIndex = messages.findIndex((message) => message.taskId === context.task.id && message.role === 'user')
    if (currentIndex > 0) {
      const history = messages.slice(0, currentIndex).slice(-12)
      const lines = history.map((message) => `${message.role === 'agent' ? 'Agent' : 'User'}: ${message.content}`)
      const prefix = 'Previous conversation (context only):\n'
      const suffix = '\n\nCurrent request:\n' + context.task.prompt
      const available = Math.max(0, 4000 - prefix.length - suffix.length)
      const historyText = lines.join('\n\n').slice(-available)
      if (historyText) prompt = prefix + historyText + suffix
    }
  }
  let storedPlan
  try {
    storedPlan =
      typeof store.getExecutionRunPlan === 'function'
        ? await store.getExecutionRunPlan(context.run.id)
        : null
  } catch {
    throw new ExecutionRunnerError(
      'model_plan_invalid',
      'The model plan for this run is invalid.',
      409,
    )
  }
  if (storedPlan === null || storedPlan === undefined) {
    throw new ExecutionRunnerError(
      'model_plan_missing',
      'The model plan for this run is missing.',
      409,
    )
  }
  const storedModelPlan = validateStoredModelPlan(storedPlan)
  if (!storedModelPlan) {
    throw new ExecutionRunnerError(
      'model_plan_invalid',
      'The model plan for this run is invalid.',
      409,
    )
  }
  return {
    taskId: context.task.id,
    runId: context.run.id,
    prompt,
    targetRepository: context.targetRepository,
    defaultBranch: context.defaultBranch,
    branchName: context.branchName,
    checksCommand:
      typeof context.project.checksCommand === 'string'
        ? context.project.checksCommand.trim()
        : '',
    modelPlan: toRunnerModelPlan(storedModelPlan),
  }
}

export async function recordRunnerCatalogPreflight(store, input) {
  if (!isRecord(input) || !hasOnlyAllowedKeys(input, [...RUNNER_REQUEST_KEYS, 'results'])) {
    throw new ExecutionRunnerError('invalid_runner_request', 'Catalog preflight request contains an unsupported field.', 400)
  }
  const request = validateRunnerRequestPayload({
    taskId: input.taskId,
    runId: input.runId,
    targetRepository: input.targetRepository,
  })
  const results = validateCatalogPreflightPayload(input)
  const context = await loadRunnerTargetContext(store, request)
  const stored = await store.getExecutionRunPlan?.(context.run.id)
  const plan = validateStoredModelPlan(stored)
  if (!plan) throw new ExecutionRunnerError('model_plan_invalid', 'The model plan for this run is invalid.', 409)
  const evaluated = evaluateCatalogPreflight(plan, results)
  const nextPlan = { ...stored, candidates: evaluated.eligible, maxAttempts: Math.min(stored.maxAttempts, evaluated.eligible.length) }
  if (typeof store.setExecutionRunPlan === 'function') await store.setExecutionRunPlan(context.run.id, nextPlan)
  if (typeof store.setExecutionRunRouting === 'function') await store.setExecutionRunRouting(context.run.id, {
    selectedModel: null,
    attempts: evaluated.skipped.map((entry) => ({ modelId: entry.modelId, provider: entry.provider, outcome: 'skipped', reason: 'model_not_in_catalog' })),
  })
  if (typeof store.setExecutionRunPreflight === 'function') await store.setExecutionRunPreflight(context.run.id, evaluated.results)
  return { skipped: evaluated.skipped.map(({ modelId, provider, slot, displayName, reason }) => ({ modelId, provider, slot, displayName, reason })), eligibleCount: evaluated.eligible.length, results: evaluated.results }
}

export async function getRunnerTargetToken(store, github, input, _config = {}) {
  const context = await loadRunnerTargetContext(store, input)
  if (!github || typeof github.createTargetToken !== 'function') {
    throw new ExecutionRunnerError(
      'target_token_unavailable',
      'A repository token could not be created for this run.',
      502,
    )
  }
  let result
  try {
    result = await github.createTargetToken({
      owner: context.owner,
      repo: context.repo,
    })
  } catch {
    throw new ExecutionRunnerError(
      'target_token_unavailable',
      'A repository token could not be created for this run.',
      502,
    )
  }
  if (!result || typeof result.token !== 'string' || !result.token) {
    throw new ExecutionRunnerError(
      'target_token_unavailable',
      'A repository token could not be created for this run.',
      502,
    )
  }
  return {
    token: result.token,
    expiresAt: result.expiresAt ?? null,
    repository: context.targetRepository,
    permissions:
      result.permissions && typeof result.permissions === 'object'
        ? result.permissions
        : { contents: 'write', pull_requests: 'write' },
  }
}

function validateNextAttemptRecord(attempt) {
  if (!isRecord(attempt)) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt must be an object.',
      400,
    )
  }
  if (!hasOnlyAllowedKeys(attempt, NEXT_ATTEMPT_KEYS)) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt contains an unsupported field.',
      400,
    )
  }
  if (typeof attempt.modelId !== 'string' || !MODEL_ID_PATTERN.test(attempt.modelId)) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt modelId is invalid.',
      400,
    )
  }
  if (typeof attempt.provider !== 'string' || !PROVIDER_ID_PATTERN.test(attempt.provider)) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt provider is invalid.',
      400,
    )
  }
  const provider = getModelProvider(attempt.provider)
  if (!provider || provider.id !== attempt.provider) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt provider is not supported.',
      400,
    )
  }
  if (!isValidModelForProvider(provider.id, attempt.modelId)) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt model does not match its provider.',
      400,
    )
  }
  if (!isValidCredentialSlot(attempt.slot)) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt credential slot is invalid.',
      400,
    )
  }
  if (!ATTEMPT_OUTCOMES.includes(attempt.outcome) || attempt.outcome === 'planned') {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt outcome must be succeeded, failed, or skipped.',
      400,
    )
  }
  if (
    attempt.reason !== undefined &&
    (typeof attempt.reason !== 'string' || !ATTEMPT_REASON_PATTERN.test(attempt.reason))
  ) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt reason is invalid.',
      400,
    )
  }
  if (
    attempt.detail !== undefined &&
    (typeof attempt.detail !== 'string' ||
      !attempt.detail.trim() ||
      attempt.detail.length > 600 ||
      /[\u0000-\u001f\u007f]/.test(attempt.detail))
  ) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The attempt detail is invalid.',
      400,
    )
  }
  return {
    modelId: attempt.modelId,
    provider: attempt.provider,
    slot: attempt.slot,
    outcome: attempt.outcome,
    ...(attempt.reason !== undefined ? { reason: attempt.reason } : {}),
    ...(attempt.detail !== undefined ? { detail: attempt.detail } : {}),
  }
}

export function validateNextAttemptRequestPayload(payload) {
  if (!isRecord(payload)) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'Next-attempt request must be an object.',
      400,
    )
  }
  if (!hasOnlyAllowedKeys(payload, [...RUNNER_REQUEST_KEYS, ...NEXT_ATTEMPT_REQUEST_KEYS])) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'Next-attempt request contains an unsupported field.',
      400,
    )
  }
  const base = validateRunnerRequestPayload({
    taskId: payload.taskId,
    runId: payload.runId,
    targetRepository: payload.targetRepository,
  })
  if (
    !Number.isInteger(payload.attemptedCount) ||
    payload.attemptedCount < 1 ||
    payload.attemptedCount > MAX_ATTEMPTS_LIMIT
  ) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      `attemptedCount must be an integer between 1 and ${MAX_ATTEMPTS_LIMIT}.`,
      400,
    )
  }
  const attempt = validateNextAttemptRecord(payload.attempt)
  return { ...base, attemptedCount: payload.attemptedCount, attempt }
}

async function recordHealthAttempt(store, storeReady, attempt, slot, nowMs) {
  if (!storeReady || !attempt) return
  if (!Number.isInteger(slot) || slot < 1 || slot > 3) return
  const existing = await store.getModelHealth({
    provider: attempt.provider,
    modelId: attempt.modelId,
    slot,
  })
  const next = applyModelHealthOutcome(
    existing,
    {
      provider: attempt.provider,
      modelId: attempt.modelId,
      slot,
      outcome: attempt.outcome,
      reason: attempt.reason,
      ...(attempt.detail ? { detail: attempt.detail } : {}),
    },
    nowMs,
  )
  if (next) await store.saveModelHealth(next)
}

function healthStoreReady(store) {
  return Boolean(
    store &&
      typeof store.getModelHealth === 'function' &&
      typeof store.saveModelHealth === 'function',
  )
}

async function resolvePlanSlotByModel(store, runId) {
  const slots = new Map()
  if (typeof store?.getExecutionRunPlan !== 'function') return slots
  try {
    const rawPlan = await store.getExecutionRunPlan(runId)
    const plan = validateStoredModelPlan(rawPlan)
    if (!plan) return slots
    for (const candidate of plan.candidates) {
      slots.set(`${candidate.provider}|${candidate.modelId}`, candidate.slot)
    }
  } catch {
    // Missing or invalid legacy plan data must not block callback storage.
  }
  return slots
}

/**
 * Record the outcome of the latest attempt and return the engine-selected next
 * attempt for this run. The workflow calls this between attempts so routing can
 * react to health changes without exposing provider keys to the hub.
 */
export async function claimNextModelAttempt(store, input) {
  const request = validateNextAttemptRequestPayload(input)
  const context = await loadRunnerTargetContext(store, {
    taskId: request.taskId,
    runId: request.runId,
    targetRepository: request.targetRepository,
  })
  let storedPlan
  try {
    storedPlan =
      typeof store.getExecutionRunPlan === 'function'
        ? await store.getExecutionRunPlan(context.run.id)
        : null
  } catch {
    throw new ExecutionRunnerError(
      'model_plan_invalid',
      'The model plan for this run is invalid.',
      409,
    )
  }
  if (storedPlan === null || storedPlan === undefined) {
    throw new ExecutionRunnerError(
      'model_plan_missing',
      'The model plan for this run is missing.',
      409,
    )
  }
  const plan = validateStoredModelPlan(storedPlan)
  if (!plan) {
    throw new ExecutionRunnerError(
      'model_plan_invalid',
      'The model plan for this run is invalid.',
      409,
    )
  }
  if (request.attemptedCount > plan.maxAttempts) {
    throw new ExecutionRunnerError(
      'attempt_budget_exceeded',
      'The run has already used its maximum model attempts.',
      409,
    )
  }
  const { attempt } = request
  const reported = plan.candidates.find(
    (candidate) =>
      candidate.provider === attempt.provider &&
      candidate.modelId === attempt.modelId &&
      candidate.slot === attempt.slot,
  )
  if (!reported) {
    throw new ExecutionRunnerError(
      'invalid_runner_request',
      'The reported attempt is not part of this run model plan.',
      400,
    )
  }

  const nowMs = Date.now()
  const existingRouting = context.run.modelRouting
  const existingAttempts = Array.isArray(existingRouting?.attempts)
    ? existingRouting.attempts.map((entry) => ({ ...entry }))
    : []
  const plannedAttempts = plan.candidates.slice(0, plan.maxAttempts).map((candidate) => ({
    modelId: candidate.modelId,
    provider: candidate.provider,
    outcome: 'planned',
    reason: candidate.reason,
  }))
  const attempts = Array.from({ length: plan.maxAttempts }, (_, index) => {
    const existing = existingAttempts[index]
    if (existing) return { ...existing }
    const planned = plannedAttempts[index]
    return planned ? { ...planned } : null
  }).filter(Boolean)

  const index = request.attemptedCount - 1
  const previous = attempts[index]
  const alreadyRecorded = Boolean(
    previous &&
      previous.outcome !== 'planned' &&
      previous.modelId === attempt.modelId &&
      previous.provider === attempt.provider &&
      previous.outcome === attempt.outcome,
  )
  if (!alreadyRecorded) {
    const ready = healthStoreReady(store)
    if (ready) {
      await recordHealthAttempt(store, ready, attempt, attempt.slot, nowMs)
    }
    attempts[index] = {
      modelId: attempt.modelId,
      provider: attempt.provider,
      outcome: attempt.outcome,
      ...(attempt.reason !== undefined ? { reason: attempt.reason } : {}),
      ...(attempt.detail !== undefined ? { detail: attempt.detail } : {}),
    }
    if (typeof store.setExecutionRunRouting === 'function') {
      await store.setExecutionRunRouting(context.run.id, {
        selectedModel: existingRouting?.selectedModel ?? null,
        attempts,
      })
    }
  }

  if (attempt.outcome === 'succeeded') {
    return {
      attempt: null,
      done: true,
      reason: 'succeeded',
      attemptsUsed: request.attemptedCount,
      maxAttempts: plan.maxAttempts,
    }
  }
  if (request.attemptedCount >= plan.maxAttempts) {
    return {
      attempt: null,
      done: true,
      reason: 'attempts_exhausted',
      attemptsUsed: request.attemptedCount,
      maxAttempts: plan.maxAttempts,
    }
  }

  // Every position before attemptedCount represents an attempt the workflow
  // already consumed, even if an earlier next-attempt report was lost and the
  // slot still carries its planned model. Excluding those prevents retrying a
  // model that already failed while the hub was unreachable.
  const attemptedKeys = new Set(
    attempts
      .slice(0, request.attemptedCount)
      .map((entry) => `${entry.provider}|${entry.modelId}`),
  )
  const remaining = plan.candidates.filter(
    (candidate) => !attemptedKeys.has(`${candidate.provider}|${candidate.modelId}`),
  )
  if (remaining.length === 0) {
    return {
      attempt: null,
      done: true,
      reason: 'no_candidates',
      attemptsUsed: request.attemptedCount,
      maxAttempts: plan.maxAttempts,
    }
  }
  const health =
    typeof store.listModelHealth === 'function' ? await store.listModelHealth() : []
  // Prefer switching away from providers that hit a rate limit in this run.
  const avoidProviders = attempts
    .slice(0, request.attemptedCount)
    .filter((entry) => entry.outcome === 'failed' && entry.reason === 'rate_limit')
    .map((entry) => entry.provider)
  const ranked = orderRoutingCandidates(remaining, { health, now: nowMs, avoidProviders })
  const next = ranked[0]
  return {
    attempt: {
      modelId: next.modelId,
      provider: next.provider,
      slot: next.slot,
      displayName: next.displayName,
      reason: next.reason,
    },
    done: false,
    attemptsUsed: request.attemptedCount,
    maxAttempts: plan.maxAttempts,
  }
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
  const nowMs = Date.parse(now)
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
  if (task.conversationId && typeof store.noteTaskRun === 'function') {
    await store.noteTaskRun(task.id, run.id)
  }
  if (payload.modelRouting) {
    const previousAttempts = Array.isArray(run.modelRouting?.attempts)
      ? run.modelRouting.attempts
      : []
    const slots = healthStoreReady(store)
      ? await resolvePlanSlotByModel(store, run.id)
      : new Map()
    for (let index = 0; index < payload.modelRouting.attempts.length; index += 1) {
      const attempt = payload.modelRouting.attempts[index]
      const previous = previousAttempts[index]
      if (
        previous &&
        previous.outcome !== 'planned' &&
        previous.modelId === attempt.modelId &&
        previous.provider === attempt.provider &&
        previous.outcome === attempt.outcome
      ) {
        continue
      }
      const slot = slots.get(`${attempt.provider}|${attempt.modelId}`)
      if (slot) {
        await recordHealthAttempt(store, healthStoreReady(store), attempt, slot, nowMs)
      }
    }
  }
  if (payload.modelRouting && typeof store.setExecutionRunRouting === 'function') {
    await store.setExecutionRunRouting(run.id, {
      selectedModel: payload.modelRouting.selectedModel ?? null,
      attempts: payload.modelRouting.attempts.map((attempt) => ({ ...attempt })),
    })
  }

  return { task: await store.getTask(task.id) }
}

export async function getTaskRun(store, taskId) {
  const task = await store.getTask(taskId)
  if (!task) return null
  const runs = await store.listExecutionRuns(taskId)
  const run = runs.length > 0 ? runs[runs.length - 1] : null
  return { task, run }
}

const RUN_SYNC_INTERVAL_MS = 8_000
const runSyncTimes = new Map()

export function parseWorkflowRunId(url) {
  if (typeof url !== 'string') return null
  try {
    const parsed = new URL(url)
    const match = parsed.pathname.match(/\/actions\/runs\/(\d+)(?:\/|$)/)
    return match ? match[1] : null
  } catch {
    return null
  }
}

// Reconciles a running task with the real GitHub Actions run state when the
// workflow could not call back (for example when the job never started).
export async function syncTaskRun(store, github, taskId, config = {}) {
  const current = await getTaskRun(store, taskId)
  if (!current || !current.task || !current.run) return current
  const { task, run } = current
  if (task.status !== 'running' || run.status !== 'running' || !run.runUrl) return current
  if (!github || typeof github.getWorkflowRun !== 'function') return current

  const runId = parseWorkflowRunId(run.runUrl)
  if (!runId) return current
  const runner = resolveExecutionRunnerConfig(github, config)

  const key = `${run.id}:${runId}`
  const nowMs = Date.now()
  const lastCheck = runSyncTimes.get(key) ?? 0
  if (nowMs - lastCheck < RUN_SYNC_INTERVAL_MS) return current
  runSyncTimes.set(key, nowMs)

  let state
  try {
    state = await github.getWorkflowRun({
      owner: runner.owner,
      repo: runner.repo,
      runId,
    })
  } catch {
    return current
  }
  if (!state || state.status !== 'completed') return current

  const now = nowIso()
  const logs = Array.isArray(task.logs) ? [...task.logs] : []
  let status = 'failed'
  let message
  if (
    state.conclusion === 'success' ||
    state.conclusion === 'neutral' ||
    state.conclusion === 'skipped'
  ) {
    status = 'completed'
    message = 'GitHub Actions reported the workflow completed.'
  } else if (state.conclusion === 'cancelled') {
    status = 'cancelled'
    message = 'The GitHub Actions workflow was cancelled.'
  } else if (!state.started) {
    message =
      'GitHub Actions did not start the workflow job, so no steps ran. Check the repository Actions billing or spending limit, then open the run logs.'
  } else if (Array.isArray(state.failedSteps) && state.failedSteps.length > 0) {
    message = `The GitHub Actions workflow failed at step "${state.failedSteps[0]}". Open the run logs for details.`
  } else {
    message = 'The GitHub Actions workflow failed. Open the run logs for details.'
  }

  logs.push({
    id: createId('log'),
    at: now,
    level: status === 'completed' ? 'success' : 'error',
    message,
  })
  const runUrl = typeof state.htmlUrl === 'string' && state.htmlUrl ? state.htmlUrl : run.runUrl ?? task.runUrl ?? null
  const errorMessage = status === 'completed' ? task.errorMessage ?? null : message
  await store.setTaskResult(task.id, {
    status,
    updatedAt: now,
    runUrl,
    pullRequest: task.pullRequest ?? null,
    errorMessage,
    logs,
    tests: task.tests ?? [],
    changedFiles: task.changedFiles ?? [],
  })
  await store.updateExecutionRun(run.id, {
    status,
    updatedAt: now,
    runUrl,
    pullRequest: run.pullRequest ?? null,
  })
  if (task.conversationId && typeof store.noteTaskRun === 'function') {
    await store.noteTaskRun(task.id, run.id)
  }
  runSyncTimes.delete(key)
  return getTaskRun(store, taskId)
}

export function isOpenAgentHubWorkflow(workflow) {
  if (!workflow || typeof workflow.path !== 'string') return false
  return (
    workflow.path === '.github/workflows/open-agent-hub.yml' ||
    workflow.path === 'open-agent-hub.yml'
  )
}

export function createExecutionGithubAdapter(provider, config = {}) {
  const runner = resolveRunnerConfig({
    repository: config.runnerRepository ?? config.repository,
    ref: config.runnerRef ?? config.ref,
  })
  return {
    runnerRepository: runner.repository,
    runnerRef: runner.ref,
    async findWorkflow({ owner, repo }) {
      const workflows = await provider.listWorkflows({ owner, repo })
      if (!Array.isArray(workflows)) return null
      return workflows.find((workflow) => isOpenAgentHubWorkflow(workflow)) || null
    },
    async dispatchWorkflow({ owner, repo, workflowId, ref, inputs }) {
      return provider.dispatchWorkflow({ owner, repo, workflowId, ref, inputs })
    },
    async getWorkflowRun({ owner, repo, runId }) {
      return provider.getWorkflowRun({ owner, repo, runId })
    },
    async createTargetToken({ owner, repo }) {
      return provider.createRepositoryToken({ owner, repo })
    },
    async getPullRequestState({ owner, repo, number }) {
      return provider.getPullRequestState({ owner, repo, number })
    },
  }
}
