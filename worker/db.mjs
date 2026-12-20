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

  return (taskRows.results ?? []).map((row) => ({
    ...toTaskBase(row),
    logs: logsByTask.get(row.id) ?? [],
    tests: testsByTask.get(row.id) ?? [],
    changedFiles: filesByTask.get(row.id) ?? [],
  }))
}

export async function getTask(db, id) {
  const [taskRows, logRows, testRows, fileRows] = await db.batch([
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
  ])

  const row = taskRows.results?.[0]
  if (!row) return null
  return {
    ...toTaskBase(row),
    logs: (logRows.results ?? []).map(toLog),
    tests: (testRows.results ?? []).map(toTest),
    changedFiles: (fileRows.results ?? []).map(toChangedFile),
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
           approval_note, error_message
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
           created_at, updated_at, run_url, pull_request_url, pull_request_number, pull_request_title
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      ),
  ])
}

export async function getExecutionRun(db, id) {
  const { results } = await db
    .prepare('SELECT * FROM execution_runs WHERE id = ?')
    .bind(id)
    .all()
  return results && results.length > 0 ? toExecutionRun(results[0]) : null
}

export async function listExecutionRuns(db, taskId) {
  const { results } = await db
    .prepare('SELECT * FROM execution_runs WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
    .bind(taskId)
    .all()
  return (results ?? []).map(toExecutionRun)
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

export function createExecutionStore(db) {
  return {
    async getAgentConfig() {
      return getAgentConfig(db)
    },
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
  }
}
