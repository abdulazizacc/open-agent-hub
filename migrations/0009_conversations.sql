CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conversations_project_id ON conversations(project_id);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'agent')),
  content TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  execution_run_id TEXT REFERENCES execution_runs(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE (conversation_id, position)
);

CREATE INDEX IF NOT EXISTS idx_conversation_messages_conversation_id
  ON conversation_messages(conversation_id);

ALTER TABLE tasks ADD COLUMN conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL;
ALTER TABLE execution_runs ADD COLUMN conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_conversation_id ON tasks(conversation_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_conversation_task ON tasks(conversation_id)
  WHERE conversation_id IS NOT NULL AND status IN ('queued', 'running', 'needs_approval');
CREATE INDEX IF NOT EXISTS idx_execution_runs_conversation_id ON execution_runs(conversation_id);

INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at)
SELECT 'conv_legacy_' || id, project_id, substr(trim(prompt), 1, 120), 0, created_at, updated_at
FROM tasks WHERE conversation_id IS NULL;

UPDATE tasks SET conversation_id = 'conv_legacy_' || id WHERE conversation_id IS NULL;
UPDATE execution_runs SET conversation_id =
  (SELECT conversation_id FROM tasks WHERE tasks.id = execution_runs.task_id)
WHERE conversation_id IS NULL;

INSERT INTO conversation_messages
  (id, conversation_id, position, role, content, task_id, execution_run_id, created_at)
SELECT 'msg_legacy_' || tasks.id, tasks.conversation_id, 0, 'user', tasks.prompt, tasks.id,
  (SELECT id FROM execution_runs WHERE task_id = tasks.id ORDER BY created_at DESC, rowid DESC LIMIT 1),
  tasks.created_at
FROM tasks WHERE tasks.conversation_id IS NOT NULL;
