-- Per-run model plan snapshot for the central runner. Safe to run more than once.

CREATE TABLE IF NOT EXISTS execution_run_plans (
  run_id TEXT PRIMARY KEY REFERENCES execution_runs(id) ON DELETE CASCADE,
  plan_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
