-- Per-model execution health memory used to demote failing or rate-limited
-- models in later routing decisions. Safe to run more than once.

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
