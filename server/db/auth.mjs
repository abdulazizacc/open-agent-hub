import { toGitHubConnection, toGitHubOAuthState, toSession } from './shared.mjs'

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
  return toSession(row)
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
  return toGitHubConnection(row)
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
