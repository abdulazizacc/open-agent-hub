export const SCHEMA = `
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

export function applyConversationSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_project_id ON conversations(project_id)`)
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
)`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_conversation_messages_conversation_id
  ON conversation_messages(conversation_id)`)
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
  db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_conversation_id ON tasks(conversation_id)')
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_conversation_task ON tasks(conversation_id) WHERE conversation_id IS NOT NULL AND status IN ('queued', 'running', 'needs_approval')",
  )
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_execution_runs_conversation_id ON execution_runs(conversation_id)',
  )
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
