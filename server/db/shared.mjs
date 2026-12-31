import { randomUUID } from 'node:crypto'
import { normalizeRouting } from '../model-router.mjs'

export const TERMINAL_RUN_STATUSES = new Set(['completed', 'failed', 'cancelled'])

export function createId(prefix) {
  return `${prefix}_${randomUUID()}`
}

export function conversationTitleFromPrompt(prompt) {
  const firstLine = String(prompt).split('\n')[0] ?? ''
  const cleaned = firstLine.trim().replace(/\s+/g, ' ')
  return cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned
}

export function parseAttemptsJson(value) {
  if (typeof value !== 'string' || !value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function parseJsonSafe(value, fallback = null) {
  if (typeof value !== 'string' || !value) return fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

export function groupChildren(rows, mapper) {
  const grouped = new Map()
  for (const row of rows ?? []) {
    const list = grouped.get(row.task_id)
    if (list) list.push(mapper(row))
    else grouped.set(row.task_id, [mapper(row)])
  }
  return grouped
}

export function toConversation(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toConversationMessage(row) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    position: row.position,
    role: row.role,
    content: row.content,
    taskId: row.task_id,
    executionRunId: row.execution_run_id,
    createdAt: row.created_at,
  }
}

export function buildConversationUpdate(patch, nowIso = new Date().toISOString()) {
  const sets = []
  const params = []
  if (patch.title !== undefined) {
    sets.push('title = ?')
    params.push(patch.title)
  }
  if (patch.archived !== undefined) {
    sets.push('archived = ?')
    params.push(patch.archived ? 1 : 0)
  }
  if (sets.length === 0) return null
  sets.push('updated_at = ?')
  params.push(nowIso)
  return { sets, params }
}

export function buildRunSummary(run, task) {
  return [
    `Request ${run.status}.`,
    task?.errorMessage || null,
    task?.pullRequest?.url ? `Pull request: ${task.pullRequest.url}` : null,
    task?.tests?.length
      ? `Checks: ${task.tests.filter((item) => item.outcome === 'passed').length}/${task.tests.length} passed.`
      : null,
    task?.changedFiles?.length
      ? `Changed files: ${task.changedFiles.map((item) => item.path).slice(0, 8).join(', ')}.`
      : null,
  ]
    .filter(Boolean)
    .join('\n')
}

export function toProject(row) {
  return {
    id: row.id,
    name: row.name,
    repositoryUrl: row.repository_url,
    defaultBranch: row.default_branch,
    checksCommand: row.checks_command,
    createdAt: row.created_at,
  }
}

export function toTaskBase(row) {
  const task = {
    id: row.id,
    projectId: row.project_id,
    conversationId: row.conversation_id ?? null,
    prompt: row.prompt,
    status: row.status,
    branchName: row.branch_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    logs: [],
    tests: [],
    changedFiles: [],
  }
  if (row.run_url) task.runUrl = row.run_url
  if (row.pull_request_url) {
    const pullRequest = { url: row.pull_request_url }
    if (row.pull_request_number !== null && row.pull_request_number !== undefined) {
      pullRequest.number = row.pull_request_number
    }
    if (row.pull_request_title) pullRequest.title = row.pull_request_title
    task.pullRequest = pullRequest
  }
  if (row.approval_note) task.approvalNote = row.approval_note
  if (row.error_message) task.errorMessage = row.error_message
  return task
}

export function toLog(row) {
  return {
    id: row.id,
    at: row.at,
    level: row.level,
    message: row.message,
  }
}

export function toTest(row) {
  const test = {
    id: row.id,
    name: row.name,
    outcome: row.outcome,
  }
  if (row.duration_ms !== null && row.duration_ms !== undefined) {
    test.durationMs = row.duration_ms
  }
  if (row.details !== null && row.details !== undefined) {
    test.details = row.details
  }
  return test
}

export function toChangedFile(row) {
  const file = { path: row.path, change: row.change }
  if (row.additions !== null && row.additions !== undefined) {
    file.additions = row.additions
  }
  if (row.deletions !== null && row.deletions !== undefined) {
    file.deletions = row.deletions
  }
  return file
}

export function buildTaskResultValues(task, data) {
  return [
    data.status ?? task.status,
    data.updatedAt ?? task.updatedAt,
    data.runUrl !== undefined ? data.runUrl : (task.runUrl ?? null),
    data.pullRequest ? data.pullRequest.url : (task.pullRequest?.url ?? null),
    data.pullRequest ? (data.pullRequest.number ?? null) : (task.pullRequest?.number ?? null),
    data.pullRequest ? (data.pullRequest.title ?? null) : (task.pullRequest?.title ?? null),
    data.errorMessage !== undefined ? data.errorMessage : (task.errorMessage ?? null),
  ]
}

export function toExecutionRun(row) {
  const run = {
    id: row.id,
    taskId: row.task_id,
    conversationId: row.conversation_id ?? null,
    repositoryUrl: row.repository_url,
    branchName: row.branch_name,
    status: row.status,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    runUrl: row.run_url,
  }
  if (row.pull_request_url) {
    run.pullRequest = { url: row.pull_request_url }
    if (row.pull_request_number !== null && row.pull_request_number !== undefined) {
      run.pullRequest.number = row.pull_request_number
    }
    if (row.pull_request_title) run.pullRequest.title = row.pull_request_title
  }
  return run
}

export function toExecutionRunRouting(row) {
  if (!row) return null
  return {
    selectedModel: row.model_id ?? null,
    attempts: parseAttemptsJson(row.attempts_json),
    updatedAt: row.updated_at,
  }
}

export function toExecutionRunPreflight(row) {
  if (!row) return null
  try {
    return { results: JSON.parse(row.results_json), createdAt: row.created_at }
  } catch {
    return null
  }
}

export function toAgentConfig(row) {
  if (!row) return null
  return {
    provider: row.provider,
    model: row.model,
    updatedAt: row.updated_at,
  }
}

export function toModelCredential(row) {
  return {
    id: row.id,
    provider: row.provider,
    slot: row.slot,
    label: row.label,
    keyHint: row.key_hint,
    validationStatus: row.validation_status,
    validationMessage: row.validation_message ?? null,
    validatedAt: row.validated_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toAgentModel(row) {
  let tags = []
  try {
    const parsed = JSON.parse(row.tags)
    if (Array.isArray(parsed)) tags = parsed.filter((tag) => typeof tag === 'string')
  } catch {
    tags = []
  }
  return {
    id: row.id,
    provider: row.provider,
    modelId: row.model_id,
    displayName: row.display_name,
    credentialId: row.credential_id,
    enabled: Boolean(row.enabled),
    priority: row.priority,
    tags,
    validationStatus: row.validation_status,
    validationMessage: row.validation_message ?? null,
    validatedAt: row.validated_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toAgentRouting(row) {
  if (!row) return normalizeRouting(null)
  return {
    ...normalizeRouting({
      maxAttempts: row.max_attempts,
      fallbackAcrossTags: Boolean(row.fallback_across_tags),
      attemptTimeoutSeconds: row.attempt_timeout_seconds,
    }),
    updatedAt: row.updated_at,
  }
}

export function toModelHealth(row) {
  return {
    provider: row.provider,
    modelId: row.model_id,
    slot: row.slot,
    successes: row.successes,
    failures: row.failures,
    consecutiveFailures: row.consecutive_failures,
    lastOutcome: row.last_outcome ?? null,
    lastReason: row.last_reason ?? null,
    lastFailureAt: row.last_failure_at ?? null,
    cooldownUntil: row.cooldown_until ?? null,
    updatedAt: row.updated_at,
  }
}

export function normalizeModelHealthRecord(record, nowIso = new Date().toISOString()) {
  return toModelHealth({
    provider: record.provider,
    model_id: record.modelId,
    slot: record.slot,
    successes: record.successes ?? 0,
    failures: record.failures ?? 0,
    consecutive_failures: record.consecutiveFailures ?? 0,
    last_outcome: record.lastOutcome ?? null,
    last_reason: record.lastReason ?? null,
    last_failure_at: record.lastFailureAt ?? null,
    cooldown_until: record.cooldownUntil ?? null,
    updated_at: record.updatedAt ?? nowIso,
  })
}

export function toSession(row) {
  if (!row) return null
  return {
    tokenHash: row.token_hash,
    csrfToken: row.csrf_token,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }
}

export function toGitHubConnection(row) {
  if (!row) return null
  return {
    installationId: row.installation_id,
    accountLogin: row.account_login,
    accountType: row.account_type,
    connectedAt: row.connected_at,
  }
}

export function toGitHubOAuthState(row) {
  if (!row) return null
  return {
    stateHash: row.state_hash,
    sessionTokenHash: row.session_token_hash,
    purpose: row.purpose,
    installationId: row.installation_id,
    codeVerifier: row.code_verifier,
    redirectUri: row.redirect_uri,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }
}

export { normalizeRouting }
