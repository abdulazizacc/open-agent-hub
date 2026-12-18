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
