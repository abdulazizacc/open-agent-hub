-- Multiple provider credentials, model pool, and routing settings.
-- Credentials store only metadata and a masked hint; raw API keys live in
-- GitHub Actions secrets. Safe to run more than once.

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
