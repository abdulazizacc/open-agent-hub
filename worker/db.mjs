import { randomUUID } from 'node:crypto'
import { normalizeRouting } from '../server/model-router.mjs'

function toProject(row) {
  return {
    id: row.id,
    name: row.name,
    repositoryUrl: row.repository_url,
    defaultBranch: row.default_branch,
    checksCommand: row.checks_command,
    createdAt: row.created_at,
  }
}

function toTaskBase(row) {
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

function toLog(row) {
  return {
    id: row.id,
    at: row.at,
    level: row.level,
    message: row.message,
  }
}

function toTest(row) {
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

function toChangedFile(row) {
  const file = { path: row.path, change: row.change }
  if (row.additions !== null && row.additions !== undefined) {
    file.additions = row.additions
  }
  if (row.deletions !== null && row.deletions !== undefined) {
    file.deletions = row.deletions
  }
  return file
}

function groupChildren(rows, mapper) {
  const grouped = new Map()
  for (const row of rows ?? []) {
    const list = grouped.get(row.task_id)
    if (list) list.push(mapper(row))
    else grouped.set(row.task_id, [mapper(row)])
  }
  return grouped
}

export async function listProjects(db) {
  const { results } = await db
    .prepare('SELECT * FROM projects ORDER BY created_at DESC, rowid DESC')
    .all()
  return (results ?? []).map(toProject)
}

export async function getProject(db, id) {
  const row = await db.prepare('SELECT * FROM projects WHERE id = ?').bind(id).first()
  return row ? toProject(row) : null
}

export function projectInsertStatement(db, project) {
  return db
    .prepare(
      `INSERT INTO projects (id, name, repository_url, default_branch, checks_command, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      project.id,
      project.name,
      project.repositoryUrl,
      project.defaultBranch,
      project.checksCommand,
      project.createdAt,
    )
}

export async function insertProject(db, project) {
  await projectInsertStatement(db, project).run()
}

export async function updateProject(db, project) {
  await db
    .prepare(
      `UPDATE projects
       SET name = ?, repository_url = ?, default_branch = ?, checks_command = ?
       WHERE id = ?`,
    )
    .bind(
      project.name,
      project.repositoryUrl,
      project.defaultBranch,
      project.checksCommand,
      project.id,
    )
    .run()
}

export async function deleteProject(db, id) {
  await db.prepare('DELETE FROM projects WHERE id = ?').bind(id).run()
}

export async function projectHasTasks(db, projectId) {
  const row = await db
    .prepare('SELECT 1 AS found FROM tasks WHERE project_id = ? LIMIT 1')
    .bind(projectId)
    .first()
  return Boolean(row)
}

export async function listTasks(db) {
  const [taskRows, logRows, testRows, fileRows] = await db.batch([
    db.prepare('SELECT * FROM tasks ORDER BY updated_at DESC, rowid DESC'),
    db.prepare(
      'SELECT task_id, id, at, level, message FROM task_logs ORDER BY task_id, position ASC',
    ),
    db.prepare(
      'SELECT task_id, id, name, outcome, duration_ms, details FROM task_tests ORDER BY task_id, position ASC',
    ),
    db.prepare(
      'SELECT task_id, path, change, additions, deletions FROM task_changed_files ORDER BY task_id, position ASC',
    ),
  ])

  const logsByTask = groupChildren(logRows.results, toLog)
  const testsByTask = groupChildren(testRows.results, toTest)
  const filesByTask = groupChildren(fileRows.results, toChangedFile)

  let routingRows = []
  try {
    const routingQuery = await db
      .prepare(
        `SELECT e.task_id, r.model_id, r.attempts_json
         FROM execution_run_routing r
         JOIN execution_runs e ON e.id = r.run_id
         ORDER BY e.created_at ASC, e.rowid ASC`,
      )
      .all()
    routingRows = routingQuery.results ?? []
  } catch {
    routingRows = []
  }
  const routingByTask = new Map()
  for (const row of routingRows) {
    routingByTask.set(row.task_id, {
      selectedModel: row.model_id ?? null,
      attempts: parseAttemptsJsonWorker(row.attempts_json),
    })
  }

  return (taskRows.results ?? []).map((row) => ({
    ...toTaskBase(row),
    logs: logsByTask.get(row.id) ?? [],
    tests: testsByTask.get(row.id) ?? [],
    changedFiles: filesByTask.get(row.id) ?? [],
    ...(routingByTask.has(row.id) ? { modelRouting: routingByTask.get(row.id) } : {}),
  }))
}

export async function getTask(db, id) {
  const [taskRows, logRows, testRows, fileRows, routingRows] = await db.batch([
    db.prepare('SELECT * FROM tasks WHERE id = ?').bind(id),
    db
      .prepare(
        'SELECT id, at, level, message FROM task_logs WHERE task_id = ? ORDER BY position ASC',
      )
      .bind(id),
    db
      .prepare(
        'SELECT id, name, outcome, duration_ms, details FROM task_tests WHERE task_id = ? ORDER BY position ASC',
      )
      .bind(id),
    db
      .prepare(
        'SELECT path, change, additions, deletions FROM task_changed_files WHERE task_id = ? ORDER BY position ASC',
      )
      .bind(id),
    db
      .prepare(
        `SELECT r.model_id, r.attempts_json
         FROM execution_run_routing r
         JOIN execution_runs e ON e.id = r.run_id
         WHERE e.task_id = ?
         ORDER BY e.created_at DESC, e.rowid DESC
         LIMIT 1`,
      )
      .bind(id),
  ])

  const row = taskRows.results?.[0]
  if (!row) return null
  const routingRow = routingRows.results?.[0]
  return {
    ...toTaskBase(row),
    logs: (logRows.results ?? []).map(toLog),
    tests: (testRows.results ?? []).map(toTest),
    changedFiles: (fileRows.results ?? []).map(toChangedFile),
    ...(routingRow
      ? {
          modelRouting: {
            selectedModel: routingRow.model_id ?? null,
            attempts: parseAttemptsJsonWorker(routingRow.attempts_json),
          },
        }
      : {}),
  }
}

function parseAttemptsJsonWorker(value) {
  if (typeof value !== 'string' || !value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export async function listTaskIds(db) {
  const { results } = await db.prepare('SELECT id FROM tasks').all()
  return (results ?? []).map((row) => row.id)
}

export async function taskExists(db, id) {
  const row = await db.prepare('SELECT 1 AS found FROM tasks WHERE id = ?').bind(id).first()
  return Boolean(row)
}

export function buildTaskInsertStatements(db, task) {
  const statements = [
    db
      .prepare(
        `INSERT INTO tasks (
           id, project_id, prompt, status, branch_name, created_at, updated_at,
           run_url, pull_request_url, pull_request_number, pull_request_title,
           approval_note, error_message, conversation_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        task.id,
        task.projectId,
        task.prompt,
        task.status,
        task.branchName,
        task.createdAt,
        task.updatedAt,
        task.runUrl ?? null,
        task.pullRequest?.url ?? null,
        task.pullRequest?.number ?? null,
        task.pullRequest?.title ?? null,
        task.approvalNote ?? null,
        task.errorMessage ?? null,
        task.conversationId ?? null,
      ),
  ]

  const insertLog = db.prepare(
    'INSERT INTO task_logs (task_id, id, position, at, level, message) VALUES (?, ?, ?, ?, ?, ?)',
  )
  task.logs.forEach((log, index) => {
    statements.push(insertLog.bind(task.id, log.id, index, log.at, log.level, log.message))
  })

  const insertTest = db.prepare(
    `INSERT INTO task_tests (task_id, id, position, name, outcome, duration_ms, details)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  task.tests.forEach((test, index) => {
    statements.push(
      insertTest.bind(
        task.id,
        test.id,
        index,
        test.name,
        test.outcome,
        test.durationMs ?? null,
        test.details ?? null,
      ),
    )
  })

  const insertFile = db.prepare(
    `INSERT INTO task_changed_files (task_id, position, path, change, additions, deletions)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
  task.changedFiles.forEach((file, index) => {
    statements.push(
      insertFile.bind(
        task.id,
        index,
        file.path,
        file.change,
        file.additions ?? null,
        file.deletions ?? null,
      ),
    )
  })

  return statements
}

export async function insertTask(db, task) {
  await db.batch(buildTaskInsertStatements(db, task))
}

export async function cancelTask(db, taskId, updatedAt, log) {
  await db.batch([
    db
      .prepare(
        `UPDATE tasks SET status = 'cancelled', updated_at = ?
         WHERE id = ? AND status IN ('queued', 'running', 'needs_approval')`,
      )
      .bind(updatedAt, taskId),
    db
      .prepare(
        `INSERT INTO task_logs (task_id, id, position, at, level, message)
         SELECT ?, ?, COALESCE(MAX(position), -1) + 1, ?, ?, ?
         FROM task_logs WHERE task_id = ?
         HAVING changes() > 0`,
      )
      .bind(taskId, log.id, log.at, log.level, log.message, taskId),
  ])
}

export async function deleteTask(db, id) {
  await db.batch([
    db.prepare('DELETE FROM task_logs WHERE task_id = ?').bind(id),
    db.prepare('DELETE FROM task_tests WHERE task_id = ?').bind(id),
    db.prepare('DELETE FROM task_changed_files WHERE task_id = ?').bind(id),
    db.prepare('DELETE FROM tasks WHERE id = ?').bind(id),
  ])
}

export async function insertSession(db, session) {
  await db
    .prepare(
      `INSERT INTO sessions (token_hash, csrf_token, created_at, expires_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(session.tokenHash, session.csrfToken, session.createdAt, session.expiresAt)
    .run()
}

export async function getSession(db, tokenHash) {
  const row = await db
    .prepare(
      'SELECT token_hash, csrf_token, created_at, expires_at FROM sessions WHERE token_hash = ?',
    )
    .bind(tokenHash)
    .first()
  if (!row) return null
  return {
    tokenHash: row.token_hash,
    csrfToken: row.csrf_token,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }
}

export async function deleteSession(db, tokenHash) {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run()
}

export async function deleteExpiredSessions(db, now) {
  await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run()
}

export async function consumeRateLimit(db, { key, windowMs, max, now }) {
  const resetAt = now + windowMs
  const results = await db.batch([
    db.prepare('DELETE FROM rate_limits WHERE reset_at <= ?').bind(now),
    db
      .prepare(
        `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE
             WHEN reset_at <= ? THEN 1
             WHEN count > ? THEN count
             ELSE count + 1
           END,
           reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END`,
      )
      .bind(key, resetAt, now, max, now, resetAt),
    db.prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?').bind(key),
  ])
  const row = results[2].results?.[0]
  const count = Number(row?.count ?? 1)
  const rowResetAt = Number(row?.reset_at ?? resetAt)
  if (count > max) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((rowResetAt - now) / 1000)),
    }
  }
  return { allowed: true, retryAfterSeconds: 0 }
}

export async function clearRateLimit(db, key) {
  await db.prepare('DELETE FROM rate_limits WHERE key = ?').bind(key).run()
}

export async function getGitHubConnection(db) {
  const row = await db
    .prepare(
      `SELECT installation_id, account_login, account_type, connected_at
       FROM github_connections WHERE id = 1`,
    )
    .first()
  if (!row) return null
  return {
    installationId: row.installation_id,
    accountLogin: row.account_login,
    accountType: row.account_type,
    connectedAt: row.connected_at,
  }
}

export async function saveGitHubConnection(db, connection) {
  await db
    .prepare(
      `INSERT INTO github_connections (
         id, installation_id, account_login, account_type, connected_at
       ) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         installation_id = excluded.installation_id,
         account_login = excluded.account_login,
         account_type = excluded.account_type,
         connected_at = excluded.connected_at`,
    )
    .bind(
      connection.installationId,
      connection.accountLogin,
      connection.accountType,
      connection.connectedAt,
    )
    .run()
}

export async function deleteGitHubConnection(db) {
  await db.prepare('DELETE FROM github_connections WHERE id = 1').run()
}

export async function insertGitHubOAuthState(db, state) {
  await db.batch([
    db
      .prepare('DELETE FROM github_oauth_states WHERE expires_at <= ?')
      .bind(state.createdAt),
    db
      .prepare(
        `INSERT INTO github_oauth_states (
           state_hash, session_token_hash, purpose, installation_id, code_verifier,
           redirect_uri, created_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        state.stateHash,
        state.sessionTokenHash,
        state.purpose,
        state.installationId ?? null,
        state.codeVerifier ?? null,
        state.redirectUri,
        state.createdAt,
        state.expiresAt,
      ),
  ])
}

function toGitHubOAuthState(row) {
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

export async function takeGitHubOAuthState(db, stateHash, now) {
  const [selected] = await db.batch([
    db
      .prepare(
        `SELECT state_hash, session_token_hash, purpose, installation_id, code_verifier,
                redirect_uri, created_at, expires_at
         FROM github_oauth_states WHERE state_hash = ?`,
      )
      .bind(stateHash),
    db
      .prepare('DELETE FROM github_oauth_states WHERE state_hash = ?')
      .bind(stateHash),
  ])
  const row = selected.results?.[0]
  if (!row || row.expires_at <= now) return null
  return toGitHubOAuthState(row)
}

export async function deleteExpiredGitHubOAuthStates(db, now) {
  await db.prepare('DELETE FROM github_oauth_states WHERE expires_at <= ?').bind(now).run()
}

export async function deleteAllGitHubOAuthStates(db) {
  await db.prepare('DELETE FROM github_oauth_states').run()
}

function toExecutionRun(row) {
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

export async function insertExecutionRun(db, run) {
  await db.batch([
    db
      .prepare(
        `INSERT INTO execution_runs (
           id, task_id, repository_url, branch_name, status, workflow_id, workflow_name,
           created_at, updated_at, run_url, pull_request_url, pull_request_number,
           pull_request_title, conversation_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        run.id,
        run.taskId,
        run.repositoryUrl,
        run.branchName,
        run.status,
        run.workflowId ?? null,
        run.workflowName ?? null,
        run.createdAt,
        run.updatedAt,
        run.runUrl ?? null,
        run.pullRequest?.url ?? null,
        run.pullRequest?.number ?? null,
        run.pullRequest?.title ?? null,
        run.conversationId ?? null,
      ),
  ])
}

async function attachExecutionRunRouting(db, run) {
  if (!run) return run
  const routing = await getExecutionRunRouting(db, run.id)
  if (routing) {
    run.modelRouting = {
      selectedModel: routing.selectedModel,
      attempts: routing.attempts,
    }
  }
  return run
}

export async function getExecutionRun(db, id) {
  const { results } = await db
    .prepare('SELECT * FROM execution_runs WHERE id = ?')
    .bind(id)
    .all()
  return results && results.length > 0
    ? attachExecutionRunRouting(db, toExecutionRun(results[0]))
    : null
}

export async function listExecutionRuns(db, taskId) {
  const { results } = await db
    .prepare('SELECT * FROM execution_runs WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
    .bind(taskId)
    .all()
  return Promise.all((results ?? []).map((row) => attachExecutionRunRouting(db, toExecutionRun(row))))
}

export async function updateExecutionRun(db, id, patch) {
  await db.batch([
    db
      .prepare(
        `UPDATE execution_runs
         SET status = ?, updated_at = ?, run_url = ?, pull_request_url = ?,
             pull_request_number = ?, pull_request_title = ?
         WHERE id = ?`,
      )
      .bind(
        patch.status,
        patch.updatedAt,
        patch.runUrl ?? null,
        patch.pullRequest?.url ?? null,
        patch.pullRequest?.number ?? null,
        patch.pullRequest?.title ?? null,
        id,
      ),
  ])
}

export async function claimExecutionCallbackNonce(db, nonce) {
  const result = await db
    .prepare('INSERT OR IGNORE INTO execution_callback_nonces (nonce, created_at) VALUES (?, ?)')
    .bind(nonce, new Date().toISOString())
    .run()
  const changes = result && result.meta ? result.meta.changes : 0
  return changes > 0
}

export async function setTaskResult(db, taskId, data) {
  const task = await getTask(db, taskId)
  if (!task) throw new Error(`Task ${taskId} not found.`)

  const statements = [
    db
      .prepare(
        `UPDATE tasks
         SET status = ?, updated_at = ?, run_url = ?, pull_request_url = ?,
             pull_request_number = ?, pull_request_title = ?, error_message = ?
         WHERE id = ?`,
      )
      .bind(
        data.status ?? task.status,
        data.updatedAt ?? task.updatedAt,
        data.runUrl !== undefined ? data.runUrl : task.runUrl ?? null,
        data.pullRequest ? data.pullRequest.url : task.pullRequest?.url ?? null,
        data.pullRequest ? (data.pullRequest.number ?? null) : task.pullRequest?.number ?? null,
        data.pullRequest ? (data.pullRequest.title ?? null) : task.pullRequest?.title ?? null,
        data.errorMessage !== undefined ? data.errorMessage : task.errorMessage ?? null,
        taskId,
      ),
  ]

  if (data.logs !== undefined) {
    statements.push(db.prepare('DELETE FROM task_logs WHERE task_id = ?').bind(taskId))
    const insertLog = db.prepare(
      'INSERT INTO task_logs (task_id, id, position, at, level, message) VALUES (?, ?, ?, ?, ?, ?)',
    )
    data.logs.forEach((log, index) => {
      statements.push(insertLog.bind(taskId, log.id, index, log.at, log.level, log.message))
    })
  }
  if (data.tests !== undefined) {
    statements.push(db.prepare('DELETE FROM task_tests WHERE task_id = ?').bind(taskId))
    const insertTest = db.prepare(
      `INSERT INTO task_tests (task_id, id, position, name, outcome, duration_ms, details)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    data.tests.forEach((test, index) => {
      statements.push(
        insertTest.bind(taskId, test.id, index, test.name, test.outcome, test.durationMs ?? null, test.details ?? null),
      )
    })
  }
  if (data.changedFiles !== undefined) {
    statements.push(db.prepare('DELETE FROM task_changed_files WHERE task_id = ?').bind(taskId))
    const insertFile = db.prepare(
      `INSERT INTO task_changed_files (task_id, position, path, change, additions, deletions)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    data.changedFiles.forEach((file, index) => {
      statements.push(insertFile.bind(taskId, index, file.path, file.change, file.additions ?? null, file.deletions ?? null))
    })
  }

  await db.batch(statements)
}

export async function getAgentConfig(db) {
  const row = await db
    .prepare('SELECT provider, model, updated_at FROM agent_config WHERE id = 1')
    .first()
  if (!row) return null
  return {
    provider: row.provider,
    model: row.model,
    updatedAt: row.updated_at,
  }
}

export async function setAgentConfig(db, config) {
  await db
    .prepare(
      `INSERT INTO agent_config (id, provider, model, updated_at)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         provider = excluded.provider,
         model = excluded.model,
         updated_at = excluded.updated_at`,
    )
    .bind(config.provider, config.model, config.updatedAt)
    .run()
}

function toModelCredential(row) {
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

function toAgentModel(row) {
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

export async function listModelCredentials(db) {
  const { results } = await db
    .prepare('SELECT * FROM model_credentials ORDER BY provider ASC, slot ASC')
    .all()
  return (results ?? []).map(toModelCredential)
}

export async function getModelCredential(db, id) {
  const row = await db
    .prepare('SELECT * FROM model_credentials WHERE id = ?')
    .bind(id)
    .first()
  return row ? toModelCredential(row) : null
}

export async function insertModelCredential(db, credential) {
  await db
    .prepare(
      `INSERT INTO model_credentials (
         id, provider, slot, label, key_hint, validation_status, validation_message,
         validated_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      credential.id,
      credential.provider,
      credential.slot,
      credential.label,
      credential.keyHint,
      credential.validationStatus ?? 'unknown',
      credential.validationMessage ?? null,
      credential.validatedAt ?? null,
      credential.createdAt,
      credential.updatedAt,
    )
    .run()
}

export async function deleteModelCredential(db, id) {
  const result = await db
    .prepare('DELETE FROM model_credentials WHERE id = ?')
    .bind(id)
    .run()
  return result && result.meta ? result.meta.changes > 0 : false
}

export async function updateModelCredential(db, credential) {
  await db
    .prepare(
      `UPDATE model_credentials
       SET label = ?, key_hint = ?, validation_status = ?, validation_message = ?,
           validated_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      credential.label,
      credential.keyHint,
      credential.validationStatus ?? 'unknown',
      credential.validationMessage ?? null,
      credential.validatedAt ?? null,
      credential.updatedAt,
      credential.id,
    )
    .run()
}

export async function setModelCredentialValidation(db, id, result) {
  await db
    .prepare(
      `UPDATE model_credentials
       SET validation_status = ?, validation_message = ?, validated_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      result.status,
      result.message ?? null,
      result.validatedAt ?? null,
      result.updatedAt ?? result.validatedAt ?? new Date().toISOString(),
      id,
    )
    .run()
}

export async function listAgentModels(db) {
  const { results } = await db
    .prepare('SELECT * FROM agent_models ORDER BY priority ASC, display_name ASC, created_at ASC')
    .all()
  return (results ?? []).map(toAgentModel)
}

export async function getAgentModel(db, id) {
  const row = await db.prepare('SELECT * FROM agent_models WHERE id = ?').bind(id).first()
  return row ? toAgentModel(row) : null
}

export async function getAgentModelByProviderModel(db, provider, modelId) {
  const row = await db
    .prepare('SELECT * FROM agent_models WHERE provider = ? AND model_id = ?')
    .bind(provider, modelId)
    .first()
  return row ? toAgentModel(row) : null
}

export async function insertAgentModel(db, model) {
  await db
    .prepare(
      `INSERT INTO agent_models (
         id, provider, model_id, display_name, credential_id, enabled, priority, tags,
         validation_status, validation_message, validated_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      model.id,
      model.provider,
      model.modelId,
      model.displayName,
      model.credentialId,
      model.enabled ? 1 : 0,
      model.priority,
      JSON.stringify(model.tags ?? []),
      model.validationStatus ?? 'unknown',
      model.validationMessage ?? null,
      model.validatedAt ?? null,
      model.createdAt,
      model.updatedAt,
    )
    .run()
}

export async function updateAgentModel(db, model) {
  await db
    .prepare(
      `UPDATE agent_models
       SET display_name = ?, enabled = ?, priority = ?, tags = ?, validation_status = ?,
           validation_message = ?, validated_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      model.displayName,
      model.enabled ? 1 : 0,
      model.priority,
      JSON.stringify(model.tags ?? []),
      model.validationStatus ?? 'unknown',
      model.validationMessage ?? null,
      model.validatedAt ?? null,
      model.updatedAt,
      model.id,
    )
    .run()
}

export async function setAgentModelValidation(db, id, result) {
  await db
    .prepare(
      `UPDATE agent_models
       SET validation_status = ?, validation_message = ?, validated_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      result.status,
      result.message ?? null,
      result.validatedAt ?? null,
      result.updatedAt ?? result.validatedAt ?? new Date().toISOString(),
      id,
    )
    .run()
}

export async function deleteAgentModel(db, id) {
  const result = await db.prepare('DELETE FROM agent_models WHERE id = ?').bind(id).run()
  return result && result.meta ? result.meta.changes > 0 : false
}

export async function getAgentRouting(db) {
  const row = await db
    .prepare(
      'SELECT max_attempts, fallback_across_tags, attempt_timeout_seconds, updated_at FROM agent_routing WHERE id = 1',
    )
    .first()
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

export async function setAgentRouting(db, routing, updatedAt = new Date().toISOString()) {
  const normalized = normalizeRouting(routing)
  await db
    .prepare(
      `INSERT INTO agent_routing (id, max_attempts, fallback_across_tags, attempt_timeout_seconds, updated_at)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         max_attempts = excluded.max_attempts,
         fallback_across_tags = excluded.fallback_across_tags,
         attempt_timeout_seconds = excluded.attempt_timeout_seconds,
         updated_at = excluded.updated_at`,
    )
    .bind(
      normalized.maxAttempts ?? 0,
      normalized.fallbackAcrossTags ? 1 : 0,
      normalized.attemptTimeoutSeconds,
      updatedAt,
    )
    .run()
  return { ...normalized, updatedAt }
}

export async function setExecutionRunRouting(db, runId, routing, updatedAt = new Date().toISOString()) {
  const attempts = Array.isArray(routing?.attempts) ? routing.attempts : []
  await db
    .prepare(
      `INSERT INTO execution_run_routing (run_id, model_id, display_name, attempts_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET
         model_id = excluded.model_id,
         display_name = excluded.display_name,
         attempts_json = excluded.attempts_json,
         updated_at = excluded.updated_at`,
    )
    .bind(
      runId,
      routing?.selectedModel ?? null,
      typeof routing?.displayName === 'string' ? routing.displayName : null,
      JSON.stringify(attempts),
      updatedAt,
    )
    .run()
}

export async function getExecutionRunRouting(db, runId) {
  const row = await db
    .prepare('SELECT model_id, attempts_json, updated_at FROM execution_run_routing WHERE run_id = ?')
    .bind(runId)
    .first()
  if (!row) return null
  return {
    selectedModel: row.model_id ?? null,
    attempts: parseAttemptsJsonWorker(row.attempts_json),
    updatedAt: row.updated_at,
  }
}

export async function setExecutionRunPlan(
  db,
  runId,
  plan,
  createdAt = new Date().toISOString(),
) {
  await db
    .prepare(
      `INSERT INTO execution_run_plans (run_id, plan_json, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET
         plan_json = excluded.plan_json,
         created_at = excluded.created_at`,
    )
    .bind(runId, JSON.stringify(plan), createdAt)
    .run()
}

export async function getExecutionRunPlan(db, runId) {
  const row = await db
    .prepare('SELECT plan_json FROM execution_run_plans WHERE run_id = ?')
    .bind(runId)
    .first()
  if (!row) return null
  try {
    return JSON.parse(row.plan_json)
  } catch {
    return null
  }
}

export async function setExecutionRunPreflight(db, runId, results, createdAt = new Date().toISOString()) {
  await db.prepare('INSERT INTO execution_run_preflight (run_id, results_json, created_at) VALUES (?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET results_json = excluded.results_json, created_at = excluded.created_at').bind(runId, JSON.stringify(results), createdAt).run()
}

export async function getExecutionRunPreflight(db, runId) {
  const row = await db.prepare('SELECT results_json, created_at FROM execution_run_preflight WHERE run_id = ?').bind(runId).first()
  if (!row) return null
  try { return { results: JSON.parse(row.results_json), createdAt: row.created_at } } catch { return null }
}

function toModelHealth(row) {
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

export async function listModelHealth(db) {
  const { results } = await db
    .prepare('SELECT * FROM model_health ORDER BY provider ASC, model_id ASC, slot ASC')
    .all()
  return (results ?? []).map(toModelHealth)
}

export async function getModelHealth(db, { provider, modelId, slot }) {
  const row = await db
    .prepare('SELECT * FROM model_health WHERE provider = ? AND model_id = ? AND slot = ?')
    .bind(provider, modelId, slot)
    .first()
  return row ? toModelHealth(row) : null
}

export async function saveModelHealth(db, record) {
  const normalized = toModelHealth({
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
    updated_at: record.updatedAt ?? new Date().toISOString(),
  })
  await db
    .prepare(
      `INSERT INTO model_health (
         provider, model_id, slot, successes, failures, consecutive_failures,
         last_outcome, last_reason, last_failure_at, cooldown_until, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider, model_id, slot) DO UPDATE SET
         successes = excluded.successes,
         failures = excluded.failures,
         consecutive_failures = excluded.consecutive_failures,
         last_outcome = excluded.last_outcome,
         last_reason = excluded.last_reason,
         last_failure_at = excluded.last_failure_at,
         cooldown_until = excluded.cooldown_until,
         updated_at = excluded.updated_at`,
    )
    .bind(
      normalized.provider,
      normalized.modelId,
      normalized.slot,
      normalized.successes,
      normalized.failures,
      normalized.consecutiveFailures,
      normalized.lastOutcome,
      normalized.lastReason,
      normalized.lastFailureAt,
      normalized.cooldownUntil,
      normalized.updatedAt,
    )
    .run()
  return normalized
}

export function createExecutionStore(db) {
  return {
    async listConversationMessages(conversationId) {
      return listConversationMessages(db, conversationId)
    },
    async getAgentConfig() {
      return getAgentConfig(db)
    },
    async getAgentRouting() {
      return getAgentRouting(db)
    },
    async listAgentModels() {
      return listAgentModels(db)
    },
    async listModelCredentials() {
      return listModelCredentials(db)
    },
    async listModelHealth() {
      return listModelHealth(db)
    },
    async getModelHealth(identity) {
      return getModelHealth(db, identity)
    },
    async saveModelHealth(record) {
      return saveModelHealth(db, record)
    },
    async setExecutionRunRouting(runId, routing) {
      await setExecutionRunRouting(db, runId, routing)
    },
    async setExecutionRunPlan(runId, plan, createdAt) {
      await setExecutionRunPlan(db, runId, plan, createdAt)
    },
    async getExecutionRunPlan(runId) {
      return getExecutionRunPlan(db, runId)
    },
    async setExecutionRunPreflight(runId, results) { await setExecutionRunPreflight(db, runId, results) },
    async getExecutionRunPreflight(runId) { return getExecutionRunPreflight(db, runId) },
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
      await insertExecutionRun(db, run)
    },
    async getExecutionRun(id) {
      return getExecutionRun(db, id)
    },
    async listExecutionRuns(taskId) {
      return listExecutionRuns(db, taskId)
    },
    async updateExecutionRun(id, patch) {
      await updateExecutionRun(db, id, patch)
    },
    async claimExecutionCallbackNonce(nonce) {
      return claimExecutionCallbackNonce(db, nonce)
    },
    async setTaskResult(taskId, data) {
      await setTaskResult(db, taskId, data)
    },
    async noteTaskRun(taskId, runId) {
      await noteTaskRun(db, taskId, runId)
    },
  }
}

function toConversationWorker(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toConversationMessageWorker(row) {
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

const WORKER_TERMINAL_RUN_STATUSES = new Set(['completed', 'failed', 'cancelled'])

function createWorkerId(prefix) {
  return `${prefix}_${randomUUID()}`
}

export async function listConversations(db, { projectId = null } = {}) {
  let sql = 'SELECT * FROM conversations'
  const params = []
  if (projectId) {
    sql += ' WHERE project_id = ?'
    params.push(projectId)
  }
  sql += ' ORDER BY created_at DESC, rowid DESC'
  const { results } = await db.prepare(sql).bind(...params).all()
  return (results ?? []).map(toConversationWorker)
}

export async function getConversation(db, id) {
  const row = await db.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first()
  return row ? toConversationWorker(row) : null
}

export async function insertConversation(db, conversation) {
  await db
    .prepare(
      'INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      conversation.id,
      conversation.projectId,
      conversation.title,
      conversation.archived ? 1 : 0,
      conversation.createdAt,
      conversation.updatedAt,
    )
    .run()
}

export async function updateConversation(db, id, patch) {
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
  if (sets.length === 0) return
  sets.push('updated_at = ?')
  params.push(new Date().toISOString())
  params.push(id)
  await db
    .prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...params)
    .run()
}

export async function conversationHasActiveTask(db, conversationId) {
  const row = await db
    .prepare(
      "SELECT 1 AS found FROM tasks WHERE conversation_id = ? AND status IN ('queued', 'running', 'needs_approval') LIMIT 1",
    )
    .bind(conversationId)
    .first()
  return Boolean(row)
}

export async function deleteConversation(db, id) {
  await db.batch([
    db
      .prepare(
        'UPDATE tasks SET conversation_id = NULL, conversation_removed = 1 WHERE conversation_id = ?',
      )
      .bind(id),
    db.prepare('UPDATE execution_runs SET conversation_id = NULL WHERE conversation_id = ?').bind(id),
    db.prepare('DELETE FROM conversation_messages WHERE conversation_id = ?').bind(id),
    db.prepare('DELETE FROM conversations WHERE id = ?').bind(id),
  ])
}

export async function listConversationMessages(db, conversationId) {
  const { results } = await db
    .prepare(
      'SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY position ASC',
    )
    .bind(conversationId)
    .all()
  return (results ?? []).map(toConversationMessageWorker)
}

export async function insertConversationMessage(db, message) {
  await db
    .prepare(
      `INSERT INTO conversation_messages (
         id, conversation_id, position, role, content, task_id, execution_run_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      message.id,
      message.conversationId,
      message.position,
      message.role,
      message.content,
      message.taskId ?? null,
      message.executionRunId ?? null,
      message.createdAt,
    )
    .run()
}

export async function setConversationMessageRun(db, messageId, runId) {
  await db
    .prepare('UPDATE conversation_messages SET execution_run_id = ? WHERE id = ?')
    .bind(runId, messageId)
    .run()
}

export async function setTaskConversation(db, taskId, conversationId) {
  await db
    .prepare('UPDATE tasks SET conversation_id = ? WHERE id = ?')
    .bind(conversationId, taskId)
    .run()
}

export async function setExecutionRunConversation(db, runId, conversationId) {
  await db
    .prepare('UPDATE execution_runs SET conversation_id = ? WHERE id = ?')
    .bind(conversationId, runId)
    .run()
}

export async function noteTaskRun(db, taskId, runId) {
  const taskRow = await db
    .prepare('SELECT conversation_id FROM tasks WHERE id = ?')
    .bind(taskId)
    .first()
  if (!taskRow || !taskRow.conversation_id) return
  await db
    .prepare(
      'UPDATE conversation_messages SET execution_run_id = ? WHERE task_id = ? AND execution_run_id IS NULL AND role = ?',
    )
    .bind(runId, taskId, 'user')
    .run()
  const run = await db.prepare('SELECT * FROM execution_runs WHERE id = ?').bind(runId).first()
  if (!run || !WORKER_TERMINAL_RUN_STATUSES.has(run.status)) return
  const exists = await db
    .prepare(
      'SELECT 1 AS found FROM conversation_messages WHERE execution_run_id = ? AND role = ? LIMIT 1',
    )
    .bind(runId, 'agent')
    .first()
  if (exists) return
  const positionRow = await db
    .prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?',
    )
    .bind(taskRow.conversation_id)
    .first()
  const task = await getTask(db, taskId)
  const summary = [
    `Request ${run.status}.`,
    task?.errorMessage || null,
    task?.pullRequest?.url ? `Pull request: ${task.pullRequest.url}` : null,
    task?.tests?.length ? `Checks: ${task.tests.filter((item) => item.outcome === 'passed').length}/${task.tests.length} passed.` : null,
    task?.changedFiles?.length ? `Changed files: ${task.changedFiles.map((item) => item.path).slice(0, 8).join(', ')}.` : null,
  ].filter(Boolean).join('\n')
  await insertConversationMessage(db, {
    id: createWorkerId('msg'),
    conversationId: taskRow.conversation_id,
    position: positionRow.next_position,
    role: 'agent',
    content: summary,
    taskId,
    executionRunId: runId,
    createdAt: run.updatedAt ?? new Date().toISOString(),
  })
}
