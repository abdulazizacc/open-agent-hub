CREATE TABLE IF NOT EXISTS execution_run_preflight (
  run_id TEXT PRIMARY KEY REFERENCES execution_runs(id) ON DELETE CASCADE,
  results_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
