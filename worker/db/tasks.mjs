import {
  buildTaskResultValues,
  groupChildren,
  parseAttemptsJson,
  toChangedFile,
  toLog,
  toTaskBase,
  toTest,
} from '../../server/db/shared.mjs'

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
      attempts: parseAttemptsJson(row.attempts_json),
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
            attempts: parseAttemptsJson(routingRow.attempts_json),
          },
        }
      : {}),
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
      .bind(...buildTaskResultValues(task, data), taskId),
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
        insertTest.bind(
          taskId,
          test.id,
          index,
          test.name,
          test.outcome,
          test.durationMs ?? null,
          test.details ?? null,
        ),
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
      statements.push(
        insertFile.bind(
          taskId,
          index,
          file.path,
          file.change,
          file.additions ?? null,
          file.deletions ?? null,
        ),
      )
    })
  }

  await db.batch(statements)
}
