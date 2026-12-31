import { toGitHubConnection, toGitHubOAuthState, toSession } from '../../server/db/shared.mjs'

export async function insertSession(db, session) {
  await db
    .prepare(
      `INSERT INTO sessions (token_hash, csrf_token, created_at, expires_at)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(session.tokenHash, session.csrfToken, session.createdAt, session.expiresAt)
    .run()
}

export async function getSession(db, tokenHash) {
  const row = await db
    .prepare(
      'SELECT token_hash, csrf_token, created_at, expires_at FROM sessions WHERE token_hash = ?',
    )
    .bind(tokenHash)
    .first()
  return toSession(row)
}

export async function deleteSession(db, tokenHash) {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run()
}

export async function deleteExpiredSessions(db, now) {
  await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run()
}

export async function consumeRateLimit(db, { key, windowMs, max, now }) {
  const resetAt = now + windowMs
  const results = await db.batch([
    db.prepare('DELETE FROM rate_limits WHERE reset_at <= ?').bind(now),
    db
      .prepare(
        `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE
             WHEN reset_at <= ? THEN 1
             WHEN count > ? THEN count
             ELSE count + 1
           END,
           reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END`,
      )
      .bind(key, resetAt, now, max, now, resetAt),
    db.prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?').bind(key),
  ])
  const row = results[2].results?.[0]
  const count = Number(row?.count ?? 1)
  const rowResetAt = Number(row?.reset_at ?? resetAt)
  if (count > max) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((rowResetAt - now) / 1000)),
    }
  }
  return { allowed: true, retryAfterSeconds: 0 }
}

export async function clearRateLimit(db, key) {
  await db.prepare('DELETE FROM rate_limits WHERE key = ?').bind(key).run()
}

export async function getGitHubConnection(db) {
  const row = await db
    .prepare(
      `SELECT installation_id, account_login, account_type, connected_at
       FROM github_connections WHERE id = 1`,
    )
    .first()
  return toGitHubConnection(row)
}

export async function saveGitHubConnection(db, connection) {
  await db
    .prepare(
      `INSERT INTO github_connections (
         id, installation_id, account_login, account_type, connected_at
       ) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         installation_id = excluded.installation_id,
         account_login = excluded.account_login,
         account_type = excluded.account_type,
         connected_at = excluded.connected_at`,
    )
    .bind(
      connection.installationId,
      connection.accountLogin,
      connection.accountType,
      connection.connectedAt,
    )
    .run()
}

export async function deleteGitHubConnection(db) {
  await db.prepare('DELETE FROM github_connections WHERE id = 1').run()
}

export async function insertGitHubOAuthState(db, state) {
  await db.batch([
    db
      .prepare('DELETE FROM github_oauth_states WHERE expires_at <= ?')
      .bind(state.createdAt),
    db
      .prepare(
        `INSERT INTO github_oauth_states (
           state_hash, session_token_hash, purpose, installation_id, code_verifier,
           redirect_uri, created_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        state.stateHash,
        state.sessionTokenHash,
        state.purpose,
        state.installationId ?? null,
        state.codeVerifier ?? null,
        state.redirectUri,
        state.createdAt,
        state.expiresAt,
      ),
  ])
}

export async function takeGitHubOAuthState(db, stateHash, now) {
  const [selected] = await db.batch([
    db
      .prepare(
        `SELECT state_hash, session_token_hash, purpose, installation_id, code_verifier,
                redirect_uri, created_at, expires_at
         FROM github_oauth_states WHERE state_hash = ?`,
      )
      .bind(stateHash),
    db.prepare('DELETE FROM github_oauth_states WHERE state_hash = ?').bind(stateHash),
  ])
  const row = selected.results?.[0]
  if (!row || row.expires_at <= now) return null
  return toGitHubOAuthState(row)
}

export async function deleteExpiredGitHubOAuthStates(db, now) {
  await db.prepare('DELETE FROM github_oauth_states WHERE expires_at <= ?').bind(now).run()
}

export async function deleteAllGitHubOAuthStates(db) {
  await db.prepare('DELETE FROM github_oauth_states').run()
}
