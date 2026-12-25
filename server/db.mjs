import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { normalizeRouting } from './model-router.mjs'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repository_url TEXT NOT NULL,
  default_branch TEXT NOT NULL,
  checks_command TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_repository_url
  ON projects (lower(repository_url));

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'queued', 'running', 'needs_approval', 'pr_ready', 'failed', 'completed', 'cancelled'
  )),
  branch_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  run_url TEXT,
  pull_request_url TEXT,
  pull_request_number INTEGER,
  pull_request_title TEXT,
  approval_note TEXT,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_project_id ON tasks (project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_updated_at ON tasks (updated_at DESC);

CREATE TABLE IF NOT EXISTS task_logs (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  at TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('info', 'success', 'warning', 'error')),
  message TEXT NOT NULL,
  PRIMARY KEY (task_id, position)
);

CREATE TABLE IF NOT EXISTS task_tests (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('passed', 'failed', 'skipped')),
  duration_ms REAL,
  details TEXT,
  PRIMARY KEY (task_id, position)
);

CREATE TABLE IF NOT EXISTS task_changed_files (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  path TEXT NOT NULL,
  change TEXT NOT NULL CHECK (change IN ('added', 'modified', 'deleted')),
  additions INTEGER,
  deletions INTEGER,
  PRIMARY KEY (task_id, position)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS github_connections (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  installation_id TEXT NOT NULL,
  account_login TEXT NOT NULL,
  account_type TEXT NOT NULL,
  connected_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS github_oauth_states (
  state_hash TEXT PRIMARY KEY,
  session_token_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('install', 'oauth')),
  installation_id TEXT,
  code_verifier TEXT,
  redirect_uri TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_github_oauth_states_expires_at
  ON github_oauth_states (expires_at);

CREATE TABLE IF NOT EXISTS execution_runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  repository_url TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  workflow_id TEXT,
  workflow_name TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  run_url TEXT,
  pull_request_url TEXT,
  pull_request_number INTEGER,
  pull_request_title TEXT
);

CREATE INDEX IF NOT EXISTS idx_execution_runs_task_id ON execution_runs(task_id);
CREATE INDEX IF NOT EXISTS idx_execution_runs_status ON execution_runs(status);

CREATE TABLE IF NOT EXISTS execution_callback_nonces (
  nonce TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_credentials (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 3),
  label TEXT NOT NULL,
  key_hint TEXT,
  validation_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (validation_status IN ('unknown', 'valid', 'invalid')),
  validation_message TEXT,
  validated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (provider, slot)
);

CREATE TABLE IF NOT EXISTS agent_models (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  credential_id TEXT NOT NULL REFERENCES model_credentials(id) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 100,
  tags TEXT NOT NULL DEFAULT '[]',
  validation_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (validation_status IN ('unknown', 'valid', 'invalid')),
  validation_message TEXT,
  validated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (provider, model_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_models_priority
  ON agent_models (enabled DESC, priority ASC);

CREATE TABLE IF NOT EXISTS agent_routing (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  max_attempts INTEGER NOT NULL DEFAULT 3,
  fallback_across_tags INTEGER NOT NULL DEFAULT 1,
  attempt_timeout_seconds INTEGER NOT NULL DEFAULT 1800,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS execution_run_routing (
  run_id TEXT PRIMARY KEY REFERENCES execution_runs(id) ON DELETE CASCADE,
  model_id TEXT,
  display_name TEXT,
  attempts_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS execution_run_plans (
  run_id TEXT PRIMARY KEY REFERENCES execution_runs(id) ON DELETE CASCADE,
  plan_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS execution_run_preflight (
  run_id TEXT PRIMARY KEY REFERENCES execution_runs(id) ON DELETE CASCADE,
  results_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_health (
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 3),
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_outcome TEXT,
  last_reason TEXT,
  last_failure_at TEXT,
  cooldown_until TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (provider, model_id, slot)
);
`

function columnExists(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column)
}

function createId(prefix) {
  return `${prefix}_${randomUUID()}`
}

function conversationTitleFromPrompt(prompt) {
  const firstLine = String(prompt).split('\n')[0] ?? ''
  const cleaned = firstLine.trim().replace(/\s+/g, ' ')
  return cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned
}

export function applyConversationSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_project_id ON conversations(project_id)`);
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'agent')),
  content TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  execution_run_id TEXT REFERENCES execution_runs(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE (conversation_id, position)
)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_conversation_messages_conversation_id
  ON conversation_messages(conversation_id)`);
  if (!columnExists(db, 'tasks', 'conversation_id')) {
    db.exec(
      'ALTER TABLE tasks ADD COLUMN conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL',
    )
  }
  if (!columnExists(db, 'execution_runs', 'conversation_id')) {
    db.exec(
      'ALTER TABLE execution_runs ADD COLUMN conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL',
    )
  }
  if (!columnExists(db, 'tasks', 'conversation_removed')) {
    db.exec(
      'ALTER TABLE tasks ADD COLUMN conversation_removed INTEGER NOT NULL DEFAULT 0',
    )
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_conversation_id ON tasks(conversation_id)');
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_conversation_task ON tasks(conversation_id) WHERE conversation_id IS NOT NULL AND status IN ('queued', 'running', 'needs_approval')");
  db.exec('CREATE INDEX IF NOT EXISTS idx_execution_runs_conversation_id ON execution_runs(conversation_id)');
}

function toConversation(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toConversationMessage(row) {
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

export function listConversations(db, { projectId = null } = {}) {
  let sql = 'SELECT * FROM conversations'
  const params = []
  if (projectId !== null && projectId !== undefined) {
    sql += ' WHERE project_id = ?'
    params.push(projectId)
  }
  sql += ' ORDER BY created_at DESC, rowid DESC'
  return db.prepare(sql).all(...params).map(toConversation)
}

export function getConversation(db, id) {
  const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id)
  return row ? toConversation(row) : null
}

export function insertConversation(db, conversation) {
  db.prepare(
    `INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    conversation.id,
    conversation.projectId,
    conversation.title,
    conversation.archived ? 1 : 0,
    conversation.createdAt,
    conversation.updatedAt,
  )
}

export function updateConversationRows(db, id, patch) {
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
  db.prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?`).run(...params)
}

export function conversationHasActiveTask(db, conversationId) {
  return Boolean(
    db
      .prepare(
        "SELECT 1 AS found FROM tasks WHERE conversation_id = ? AND status IN ('queued', 'running', 'needs_approval') LIMIT 1",
      )
      .get(conversationId),
  )
}

export function deleteConversationRows(db, id) {
  withTransaction(db, () => {
    db.prepare(
      'UPDATE tasks SET conversation_id = NULL, conversation_removed = 1 WHERE conversation_id = ?',
    ).run(id)
    db.prepare('UPDATE execution_runs SET conversation_id = NULL WHERE conversation_id = ?').run(id)
    db.prepare('DELETE FROM conversation_messages WHERE conversation_id = ?').run(id)
    db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
  })
}

export function listConversationMessages(db, conversationId) {
  return db
    .prepare(
      'SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY position ASC',
    )
    .all(conversationId)
    .map(toConversationMessage)
}

export function insertConversationMessage(db, message) {
  db.prepare(
    `INSERT INTO conversation_messages (
       id, conversation_id, position, role, content, task_id, execution_run_id, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    message.id,
    message.conversationId,
    message.position,
    message.role,
    message.content,
    message.taskId ?? null,
    message.executionRunId ?? null,
    message.createdAt,
  )
}

export function setConversationMessageRun(db, messageId, runId) {
  db.prepare('UPDATE conversation_messages SET execution_run_id = ? WHERE id = ?').run(
    runId,
    messageId,
  )
}

export function setTaskConversation(db, taskId, conversationId) {
  db.prepare('UPDATE tasks SET conversation_id = ? WHERE id = ?').run(conversationId, taskId)
}

export function setExecutionRunConversation(db, runId, conversationId) {
  db.prepare('UPDATE execution_runs SET conversation_id = ? WHERE id = ?').run(
    conversationId,
    runId,
  )
}

const TERMINAL_RUN_STATUSES = new Set(['completed', 'failed', 'cancelled'])

export function noteTaskRun(db, taskId, runId) {
  const taskRow = db.prepare('SELECT conversation_id FROM tasks WHERE id = ?').get(taskId)
  if (!taskRow || !taskRow.conversation_id) return
  db.prepare(
    'UPDATE conversation_messages SET execution_run_id = ? WHERE task_id = ? AND execution_run_id IS NULL AND role = ?',
  ).run(runId, taskId, 'user')
  const run = db.prepare('SELECT * FROM execution_runs WHERE id = ?').get(runId)
  if (!run || !TERMINAL_RUN_STATUSES.has(run.status)) return
  const exists = db
    .prepare(
      'SELECT 1 AS found FROM conversation_messages WHERE execution_run_id = ? AND role = ? LIMIT 1',
    )
    .get(runId, 'agent')
  if (exists) return
  const conversationId = taskRow.conversation_id
  const positionRow = db
    .prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM conversation_messages WHERE conversation_id = ?',
    )
    .get(conversationId)
  const task = getTask(db, taskId)
  const summary = [
    `Request ${run.status}.`,
    task?.errorMessage || null,
    task?.pullRequest?.url ? `Pull request: ${task.pullRequest.url}` : null,
    task?.tests?.length ? `Checks: ${task.tests.filter((item) => item.outcome === 'passed').length}/${task.tests.length} passed.` : null,
    task?.changedFiles?.length ? `Changed files: ${task.changedFiles.map((item) => item.path).slice(0, 8).join(', ')}.` : null,
  ].filter(Boolean).join('\n')
  insertConversationMessage(db, {
    id: createId('msg'),
    conversationId,
    position: positionRow.next_position,
    role: 'agent',
    content: summary,
    taskId,
    executionRunId: runId,
    createdAt: run.updatedAt ?? new Date().toISOString(),
  })
}

export function openDatabase(dbPath) {
  const isMemory = dbPath === ':memory:'
  if (!isMemory) {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true })
  }
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec('PRAGMA busy_timeout = 5000;')
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;')
  }
  db.exec(SCHEMA)
  applyConversationSchema(db)
  migrateConversations(db)
  return db
}

export function migrateConversations(db) {
  const tasks = db
    .prepare(
      'SELECT * FROM tasks WHERE conversation_id IS NULL AND conversation_removed = 0 ORDER BY created_at ASC, rowid ASC',
    )
    .all()
  for (const task of tasks) {
    if (task.conversation_id) continue
    withTransaction(db, () => {
      const now = task.created_at
      const conversation = {
        id: createId('conv'),
        projectId: task.project_id,
        title: conversationTitleFromPrompt(task.prompt),
        archived: false,
        createdAt: now,
        updatedAt: now,
      }
      insertConversation(db, conversation)
      setTaskConversation(db, task.id, conversation.id)
      const runs = db
        .prepare('SELECT * FROM execution_runs WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
        .all(task.id)
      for (const run of runs) {
        setExecutionRunConversation(db, run.id, conversation.id)
      }
      insertConversationMessage(db, {
        id: createId('msg'),
        conversationId: conversation.id,
        position: 0,
        role: 'user',
        content: task.prompt,
        taskId: task.id,
        executionRunId: runs.length > 0 ? runs[runs.length - 1].id : null,
        createdAt: task.created_at,
      })
    })
  }
}

export function withTransaction(db, callback) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = callback()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Ignore rollback failures; the original error is more useful.
    }
    throw error
  }
}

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

function loadTaskChildren(db, task) {
  task.logs = db
    .prepare(
      'SELECT id, at, level, message FROM task_logs WHERE task_id = ? ORDER BY position ASC',
    )
    .all(task.id)
    .map((row) => ({
      id: row.id,
      at: row.at,
      level: row.level,
      message: row.message,
    }))

  task.tests = db
    .prepare(
      'SELECT id, name, outcome, duration_ms, details FROM task_tests WHERE task_id = ? ORDER BY position ASC',
    )
    .all(task.id)
    .map((row) => {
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
    })

  task.changedFiles = db
    .prepare(
      'SELECT path, change, additions, deletions FROM task_changed_files WHERE task_id = ? ORDER BY position ASC',
    )
    .all(task.id)
    .map((row) => {
      const file = { path: row.path, change: row.change }
      if (row.additions !== null && row.additions !== undefined) {
        file.additions = row.additions
      }
      if (row.deletions !== null && row.deletions !== undefined) {
        file.deletions = row.deletions
      }
      return file
    })

  return loadLatestTaskRouting(db, task)
}

function parseAttemptsJson(value) {
  if (typeof value !== 'string' || !value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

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
  const preflight = db.prepare(`SELECT p.results_json, p.created_at FROM execution_run_preflight p JOIN execution_runs e ON e.id = p.run_id WHERE e.task_id = ? ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1`).get(task.id)
  if (preflight) {
    try { task.catalogPreflight = { results: JSON.parse(preflight.results_json), createdAt: preflight.created_at } } catch {}
  }
  return task
}

export function listProjects(db) {
  return db
    .prepare('SELECT * FROM projects ORDER BY created_at DESC, rowid DESC')
    .all()
    .map(toProject)
}

export function getProject(db, id) {
  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
  return row ? toProject(row) : null
}

export function insertProjectRows(db, project) {
  db.prepare(
    `INSERT INTO projects (id, name, repository_url, default_branch, checks_command, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    project.id,
    project.name,
    project.repositoryUrl,
    project.defaultBranch,
    project.checksCommand,
    project.createdAt,
  )
}

export function updateProjectRows(db, project) {
  db.prepare(
    `UPDATE projects
     SET name = ?, repository_url = ?, default_branch = ?, checks_command = ?
     WHERE id = ?`,
  ).run(
    project.name,
    project.repositoryUrl,
    project.defaultBranch,
    project.checksCommand,
    project.id,
  )
}

export function deleteProjectRows(db, id) {
  db.prepare('DELETE FROM projects WHERE id = ?').run(id)
}

export function projectHasTasks(db, projectId) {
  return Boolean(
    db.prepare('SELECT 1 AS found FROM tasks WHERE project_id = ? LIMIT 1').get(projectId),
  )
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
    .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM task_logs WHERE task_id = ?')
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

export function insertExecutionRunRows(db, run) {
  db.prepare(
    `INSERT INTO execution_runs (
       id, task_id, repository_url, branch_name, status, workflow_id, workflow_name,
       created_at, updated_at, run_url, pull_request_url, pull_request_number,
       pull_request_title, conversation_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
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
  )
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

function attachExecutionRunRouting(db, run) {
  if (!run) return run
  const routing = getExecutionRunRouting(db, run.id)
  if (routing) {
    run.modelRouting = {
      selectedModel: routing.selectedModel,
      attempts: routing.attempts,
    }
  }
  return run
}

export function getExecutionRun(db, id) {
  const row = db.prepare('SELECT * FROM execution_runs WHERE id = ?').get(id)
  return row ? attachExecutionRunRouting(db, toExecutionRun(row)) : null
}

export function listExecutionRuns(db, taskId) {
  return db
    .prepare('SELECT * FROM execution_runs WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(taskId)
    .map((row) => attachExecutionRunRouting(db, toExecutionRun(row)))
}

export function updateExecutionRunRows(db, id, patch) {
  db.prepare(
    `UPDATE execution_runs
     SET status = ?, updated_at = ?, run_url = ?, pull_request_url = ?,
         pull_request_number = ?, pull_request_title = ?
     WHERE id = ?`,
  ).run(
    patch.status,
    patch.updatedAt,
    patch.runUrl ?? null,
    patch.pullRequest?.url ?? null,
    patch.pullRequest?.number ?? null,
    patch.pullRequest?.title ?? null,
    id,
  )
}

export function claimExecutionCallbackNonce(db, nonce) {
  const result = db
    .prepare('INSERT OR IGNORE INTO execution_callback_nonces (nonce, created_at) VALUES (?, ?)')
    .run(nonce, new Date().toISOString())
  return result.changes > 0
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
    insertFile.run(taskId, index, file.path, file.change, file.additions ?? null, file.deletions ?? null)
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
    ).run(
      data.status ?? task.status,
      data.updatedAt ?? task.updatedAt,
      data.runUrl !== undefined ? data.runUrl : task.runUrl ?? null,
      data.pullRequest ? data.pullRequest.url : task.pullRequest?.url ?? null,
      data.pullRequest ? (data.pullRequest.number ?? null) : task.pullRequest?.number ?? null,
      data.pullRequest ? (data.pullRequest.title ?? null) : task.pullRequest?.title ?? null,
      data.errorMessage !== undefined ? data.errorMessage : task.errorMessage ?? null,
      taskId,
    )
    if (data.logs) replaceTaskLogs(db, taskId, data.logs)
    if (data.tests) replaceTaskTests(db, taskId, data.tests)
    if (data.changedFiles) replaceTaskChangedFiles(db, taskId, data.changedFiles)
  })
}

export function getAgentConfig(db) {
  const row = db
    .prepare('SELECT provider, model, updated_at FROM agent_config WHERE id = 1')
    .get()
  if (!row) return null
  return {
    provider: row.provider,
    model: row.model,
    updatedAt: row.updated_at,
  }
}

export function setAgentConfig(db, config) {
  db.prepare(
    `INSERT INTO agent_config (id, provider, model, updated_at)
     VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       provider = excluded.provider,
       model = excluded.model,
       updated_at = excluded.updated_at`,
  ).run(config.provider, config.model, config.updatedAt)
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

export function listModelCredentials(db) {
  return db
    .prepare('SELECT * FROM model_credentials ORDER BY provider ASC, slot ASC')
    .all()
    .map(toModelCredential)
}

export function getModelCredential(db, id) {
  const row = db.prepare('SELECT * FROM model_credentials WHERE id = ?').get(id)
  return row ? toModelCredential(row) : null
}

export function getModelCredentialBySlot(db, provider, slot) {
  const row = db
    .prepare('SELECT * FROM model_credentials WHERE provider = ? AND slot = ?')
    .get(provider, slot)
  return row ? toModelCredential(row) : null
}

export function insertModelCredential(db, credential) {
  db.prepare(
    `INSERT INTO model_credentials (
       id, provider, slot, label, key_hint, validation_status, validation_message,
       validated_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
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
}

export function deleteModelCredential(db, id) {
  return db.prepare('DELETE FROM model_credentials WHERE id = ?').run(id).changes > 0
}

export function updateModelCredential(db, credential) {
  db.prepare(
    `UPDATE model_credentials
     SET label = ?, key_hint = ?, validation_status = ?, validation_message = ?,
         validated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    credential.label,
    credential.keyHint,
    credential.validationStatus ?? 'unknown',
    credential.validationMessage ?? null,
    credential.validatedAt ?? null,
    credential.updatedAt,
    credential.id,
  )
}

export function setModelCredentialValidation(db, id, result) {
  db.prepare(
    `UPDATE model_credentials
     SET validation_status = ?, validation_message = ?, validated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    result.status,
    result.message ?? null,
    result.validatedAt ?? null,
    result.updatedAt ?? result.validatedAt ?? new Date().toISOString(),
    id,
  )
}

export function listAgentModels(db) {
  return db
    .prepare('SELECT * FROM agent_models ORDER BY priority ASC, display_name ASC, created_at ASC')
    .all()
    .map(toAgentModel)
}

export function getAgentModel(db, id) {
  const row = db.prepare('SELECT * FROM agent_models WHERE id = ?').get(id)
  return row ? toAgentModel(row) : null
}

export function getAgentModelByProviderModel(db, provider, modelId) {
  const row = db
    .prepare('SELECT * FROM agent_models WHERE provider = ? AND model_id = ?')
    .get(provider, modelId)
  return row ? toAgentModel(row) : null
}

export function insertAgentModel(db, model) {
  db.prepare(
    `INSERT INTO agent_models (
       id, provider, model_id, display_name, credential_id, enabled, priority, tags,
       validation_status, validation_message, validated_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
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
}

export function updateAgentModel(db, model) {
  db.prepare(
    `UPDATE agent_models
     SET display_name = ?, enabled = ?, priority = ?, tags = ?, validation_status = ?,
         validation_message = ?, validated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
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
}

export function setAgentModelValidation(db, id, result) {
  db.prepare(
    `UPDATE agent_models
     SET validation_status = ?, validation_message = ?, validated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    result.status,
    result.message ?? null,
    result.validatedAt ?? null,
    result.updatedAt ?? result.validatedAt ?? new Date().toISOString(),
    id,
  )
}

export function deleteAgentModel(db, id) {
  return db.prepare('DELETE FROM agent_models WHERE id = ?').run(id).changes > 0
}

export function getAgentRouting(db) {
  const row = db
    .prepare('SELECT max_attempts, fallback_across_tags, attempt_timeout_seconds, updated_at FROM agent_routing WHERE id = 1')
    .get()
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

export function setAgentRouting(db, routing, updatedAt = new Date().toISOString()) {
  const normalized = normalizeRouting(routing)
  db.prepare(
    `INSERT INTO agent_routing (id, max_attempts, fallback_across_tags, attempt_timeout_seconds, updated_at)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       max_attempts = excluded.max_attempts,
       fallback_across_tags = excluded.fallback_across_tags,
       attempt_timeout_seconds = excluded.attempt_timeout_seconds,
       updated_at = excluded.updated_at`,
  ).run(
    normalized.maxAttempts ?? 0,
    normalized.fallbackAcrossTags ? 1 : 0,
    normalized.attemptTimeoutSeconds,
    updatedAt,
  )
  return { ...normalized, updatedAt }
}

export function setExecutionRunRouting(db, runId, routing, updatedAt = new Date().toISOString()) {
  const attempts = Array.isArray(routing?.attempts) ? routing.attempts : []
  db.prepare(
    `INSERT INTO execution_run_routing (run_id, model_id, display_name, attempts_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       model_id = excluded.model_id,
       display_name = excluded.display_name,
       attempts_json = excluded.attempts_json,
       updated_at = excluded.updated_at`,
  ).run(
    runId,
    routing?.selectedModel ?? null,
    typeof routing?.displayName === 'string' ? routing.displayName : null,
    JSON.stringify(attempts),
    updatedAt,
  )
}

export function getExecutionRunRouting(db, runId) {
  const row = db
    .prepare('SELECT model_id, attempts_json, updated_at FROM execution_run_routing WHERE run_id = ?')
    .get(runId)
  if (!row) return null
  return {
    selectedModel: row.model_id ?? null,
    attempts: parseAttemptsJson(row.attempts_json),
    updatedAt: row.updated_at,
  }
}

export function setExecutionRunPlan(db, runId, plan, createdAt = new Date().toISOString()) {
  db.prepare(
    `INSERT INTO execution_run_plans (run_id, plan_json, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       plan_json = excluded.plan_json,
       created_at = excluded.created_at`,
  ).run(runId, JSON.stringify(plan), createdAt)
}

export function getExecutionRunPlan(db, runId) {
  const row = db
    .prepare('SELECT plan_json FROM execution_run_plans WHERE run_id = ?')
    .get(runId)
  if (!row) return null
  try {
    return JSON.parse(row.plan_json)
  } catch {
    return null
  }
}

export function setExecutionRunPreflight(db, runId, results, createdAt = new Date().toISOString()) {
  db.prepare('INSERT INTO execution_run_preflight (run_id, results_json, created_at) VALUES (?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET results_json = excluded.results_json, created_at = excluded.created_at').run(runId, JSON.stringify(results), createdAt)
}

export function getExecutionRunPreflight(db, runId) {
  const row = db.prepare('SELECT results_json, created_at FROM execution_run_preflight WHERE run_id = ?').get(runId)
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

export function listModelHealth(db) {
  return db
    .prepare('SELECT * FROM model_health ORDER BY provider ASC, model_id ASC, slot ASC')
    .all()
    .map(toModelHealth)
}

export function getModelHealth(db, { provider, modelId, slot }) {
  const row = db
    .prepare('SELECT * FROM model_health WHERE provider = ? AND model_id = ? AND slot = ?')
    .get(provider, modelId, slot)
  return row ? toModelHealth(row) : null
}

export function saveModelHealth(db, record) {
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
  db.prepare(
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
  ).run(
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
      setExecutionRunRouting(db, runId, routing)
    },
    async setExecutionRunPlan(runId, plan, createdAt) {
      setExecutionRunPlan(db, runId, plan, createdAt)
    },
    async getExecutionRunPlan(runId) {
      return getExecutionRunPlan(db, runId)
    },
    async setExecutionRunPreflight(runId, results) { setExecutionRunPreflight(db, runId, results) },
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
    async noteTaskRun(taskId, runId) {
      noteTaskRun(db, taskId, runId)
    },
  }
}

export function insertSession(db, session) {
  db.prepare(
    `INSERT INTO sessions (token_hash, csrf_token, created_at, expires_at)
     VALUES (?, ?, ?, ?)`,
  ).run(session.tokenHash, session.csrfToken, session.createdAt, session.expiresAt)
}

export function getSession(db, tokenHash) {
  const row = db
    .prepare('SELECT token_hash, csrf_token, created_at, expires_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash)
  if (!row) return null
  return {
    tokenHash: row.token_hash,
    csrfToken: row.csrf_token,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }
}

export function deleteSession(db, tokenHash) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash)
}

export function deleteExpiredSessions(db, now) {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now)
}

export function getGitHubConnection(db) {
  const row = db
    .prepare(
      `SELECT installation_id, account_login, account_type, connected_at
       FROM github_connections WHERE id = 1`,
    )
    .get()
  if (!row) return null
  return {
    installationId: row.installation_id,
    accountLogin: row.account_login,
    accountType: row.account_type,
    connectedAt: row.connected_at,
  }
}

export function saveGitHubConnection(db, connection) {
  db.prepare(
    `INSERT INTO github_connections (
       id, installation_id, account_login, account_type, connected_at
     ) VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       installation_id = excluded.installation_id,
       account_login = excluded.account_login,
       account_type = excluded.account_type,
       connected_at = excluded.connected_at`,
  ).run(
    connection.installationId,
    connection.accountLogin,
    connection.accountType,
    connection.connectedAt,
  )
}

export function deleteGitHubConnection(db) {
  db.prepare('DELETE FROM github_connections WHERE id = 1').run()
}

export function insertGitHubOAuthState(db, state) {
  db.prepare(
    `INSERT INTO github_oauth_states (
       state_hash, session_token_hash, purpose, installation_id, code_verifier,
       redirect_uri, created_at, expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    state.stateHash,
    state.sessionTokenHash,
    state.purpose,
    state.installationId ?? null,
    state.codeVerifier ?? null,
    state.redirectUri,
    state.createdAt,
    state.expiresAt,
  )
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

export function takeGitHubOAuthState(db, stateHash, now) {
  const row = db
    .prepare(
      `SELECT state_hash, session_token_hash, purpose, installation_id, code_verifier,
              redirect_uri, created_at, expires_at
       FROM github_oauth_states WHERE state_hash = ?`,
    )
    .get(stateHash)
  if (!row) return null
  db.prepare('DELETE FROM github_oauth_states WHERE state_hash = ?').run(stateHash)
  if (row.expires_at <= now) return null
  return toGitHubOAuthState(row)
}

export function deleteExpiredGitHubOAuthStates(db, now) {
  db.prepare('DELETE FROM github_oauth_states WHERE expires_at <= ?').run(now)
}

export function deleteAllGitHubOAuthStates(db) {
  db.prepare('DELETE FROM github_oauth_states').run()
}
