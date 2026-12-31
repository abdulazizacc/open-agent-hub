import { withTransaction } from './schema.mjs'
import {
  buildTaskResultValues,
  parseAttemptsJson,
  toChangedFile,
  toLog,
  toTaskBase,
  toTest,
} from './shared.mjs'

function loadLatestTaskRouting(db, task) {
  const row = db
    .prepare(
      `SELECT r.model_id, r.attempts_json
       FROM execution_run_routing r
       JOIN execution_runs e ON e.id = r.run_id
       WHERE e.task_id = ?
       ORDER BY e.created_at DESC, e.rowid DESC
       LIMIT 1`,
    )
    .get(task.id)
  if (!row) return task
  task.modelRouting = {
    selectedModel: row.model_id ?? null,
    attempts: parseAttemptsJson(row.attempts_json),
  }
  const preflight = db
    .prepare(
      `SELECT p.results_json, p.created_at
       FROM execution_run_preflight p
       JOIN execution_runs e ON e.id = p.run_id
       WHERE e.task_id = ?
       ORDER BY e.created_at DESC, e.rowid DESC
       LIMIT 1`,
    )
    .get(task.id)
  if (preflight) {
    try {
      task.catalogPreflight = {
        results: JSON.parse(preflight.results_json),
        createdAt: preflight.created_at,
      }
    } catch {
      // Ignore malformed preflight payloads on read.
    }
  }
  return task
}

function loadTaskChildren(db, task) {
  task.logs = db
    .prepare(
      'SELECT id, at, level, message FROM task_logs WHERE task_id = ? ORDER BY position ASC',
    )
    .all(task.id)
    .map(toLog)

  task.tests = db
    .prepare(
      'SELECT id, name, outcome, duration_ms, details FROM task_tests WHERE task_id = ? ORDER BY position ASC',
    )
    .all(task.id)
    .map(toTest)

  task.changedFiles = db
    .prepare(
      'SELECT path, change, additions, deletions FROM task_changed_files WHERE task_id = ? ORDER BY position ASC',
    )
    .all(task.id)
    .map(toChangedFile)

  return loadLatestTaskRouting(db, task)
}

export function listTasks(db) {
  return db
    .prepare('SELECT * FROM tasks ORDER BY updated_at DESC, rowid DESC')
    .all()
    .map((row) => loadTaskChildren(db, toTaskBase(row)))
}

export function getTask(db, id) {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
  return row ? loadTaskChildren(db, toTaskBase(row)) : null
}

export function taskExists(db, id) {
  return Boolean(db.prepare('SELECT 1 AS found FROM tasks WHERE id = ?').get(id))
}

export function insertTaskRows(db, task) {
  db.prepare(
    `INSERT INTO tasks (
       id, project_id, prompt, status, branch_name, created_at, updated_at,
       run_url, pull_request_url, pull_request_number, pull_request_title,
       approval_note, error_message, conversation_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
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
  )

  const insertLog = db.prepare(
    'INSERT INTO task_logs (task_id, id, position, at, level, message) VALUES (?, ?, ?, ?, ?, ?)',
  )
  task.logs.forEach((log, index) => {
    insertLog.run(task.id, log.id, index, log.at, log.level, log.message)
  })

  const insertTest = db.prepare(
    `INSERT INTO task_tests (task_id, id, position, name, outcome, duration_ms, details)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  task.tests.forEach((test, index) => {
    insertTest.run(
      task.id,
      test.id,
      index,
      test.name,
      test.outcome,
      test.durationMs ?? null,
      test.details ?? null,
    )
  })

  const insertFile = db.prepare(
    `INSERT INTO task_changed_files (task_id, position, path, change, additions, deletions)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
  task.changedFiles.forEach((file, index) => {
    insertFile.run(
      task.id,
      index,
      file.path,
      file.change,
      file.additions ?? null,
      file.deletions ?? null,
    )
  })
}

export function appendTaskLog(db, taskId, log) {
  const row = db
    .prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM task_logs WHERE task_id = ?',
    )
    .get(taskId)
  db.prepare(
    'INSERT INTO task_logs (task_id, id, position, at, level, message) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(taskId, log.id, row.next_position, log.at, log.level, log.message)
}

export function cancelTaskRows(db, taskId, updatedAt, log) {
  withTransaction(db, () => {
    db.prepare("UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
      updatedAt,
      taskId,
    )
    appendTaskLog(db, taskId, log)
  })
}

export function deleteTaskRows(db, id) {
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
}

function replaceTaskLogs(db, taskId, logs) {
  db.prepare('DELETE FROM task_logs WHERE task_id = ?').run(taskId)
  const insertLog = db.prepare(
    'INSERT INTO task_logs (task_id, id, position, at, level, message) VALUES (?, ?, ?, ?, ?, ?)',
  )
  logs.forEach((log, index) => {
    insertLog.run(taskId, log.id, index, log.at, log.level, log.message)
  })
}

function replaceTaskTests(db, taskId, tests) {
  db.prepare('DELETE FROM task_tests WHERE task_id = ?').run(taskId)
  const insertTest = db.prepare(
    `INSERT INTO task_tests (task_id, id, position, name, outcome, duration_ms, details)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  tests.forEach((test, index) => {
    insertTest.run(
      taskId,
      test.id,
      index,
      test.name,
      test.outcome,
      test.durationMs ?? null,
      test.details ?? null,
    )
  })
}

function replaceTaskChangedFiles(db, taskId, files) {
  db.prepare('DELETE FROM task_changed_files WHERE task_id = ?').run(taskId)
  const insertFile = db.prepare(
    `INSERT INTO task_changed_files (task_id, position, path, change, additions, deletions)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
  files.forEach((file, index) => {
    insertFile.run(
      taskId,
      index,
      file.path,
      file.change,
      file.additions ?? null,
      file.deletions ?? null,
    )
  })
}

export function setTaskResultRows(db, taskId, data) {
  const task = getTask(db, taskId)
  if (!task) throw new Error(`Task ${taskId} not found.`)
  withTransaction(db, () => {
    db.prepare(
      `UPDATE tasks
       SET status = ?, updated_at = ?, run_url = ?, pull_request_url = ?,
           pull_request_number = ?, pull_request_title = ?, error_message = ?
       WHERE id = ?`,
    ).run(...buildTaskResultValues(task, data), taskId)
    if (data.logs) replaceTaskLogs(db, taskId, data.logs)
    if (data.tests) replaceTaskTests(db, taskId, data.tests)
    if (data.changedFiles) replaceTaskChangedFiles(db, taskId, data.changedFiles)
  })
}
