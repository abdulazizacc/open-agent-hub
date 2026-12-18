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
