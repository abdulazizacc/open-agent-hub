import {
  normalizeModelHealthRecord,
  normalizeRouting,
  toAgentConfig,
  toAgentModel,
  toAgentRouting,
  toModelCredential,
  toModelHealth,
} from './shared.mjs'

export function getAgentConfig(db) {
  const row = db
    .prepare('SELECT provider, model, updated_at FROM agent_config WHERE id = 1')
    .get()
  return toAgentConfig(row)
}

export function setAgentConfig(db, config) {
  db.prepare(
    `INSERT INTO agent_config (id, provider, model, updated_at)
     VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       provider = excluded.provider,
       model = excluded.model,
       updated_at = excluded.updated_at`,
  ).run(config.provider, config.model, config.updatedAt)
}

export function listModelCredentials(db) {
  return db
    .prepare('SELECT * FROM model_credentials ORDER BY provider ASC, slot ASC')
    .all()
    .map(toModelCredential)
}

export function getModelCredential(db, id) {
  const row = db.prepare('SELECT * FROM model_credentials WHERE id = ?').get(id)
  return row ? toModelCredential(row) : null
}

export function getModelCredentialBySlot(db, provider, slot) {
  const row = db
    .prepare('SELECT * FROM model_credentials WHERE provider = ? AND slot = ?')
    .get(provider, slot)
  return row ? toModelCredential(row) : null
}

export function insertModelCredential(db, credential) {
  db.prepare(
    `INSERT INTO model_credentials (
       id, provider, slot, label, key_hint, validation_status, validation_message,
       validated_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    credential.id,
    credential.provider,
    credential.slot,
    credential.label,
    credential.keyHint,
    credential.validationStatus ?? 'unknown',
    credential.validationMessage ?? null,
    credential.validatedAt ?? null,
    credential.createdAt,
    credential.updatedAt,
  )
}

export function deleteModelCredential(db, id) {
  return db.prepare('DELETE FROM model_credentials WHERE id = ?').run(id).changes > 0
}

export function updateModelCredential(db, credential) {
  db.prepare(
    `UPDATE model_credentials
     SET label = ?, key_hint = ?, validation_status = ?, validation_message = ?,
         validated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    credential.label,
    credential.keyHint,
    credential.validationStatus ?? 'unknown',
    credential.validationMessage ?? null,
    credential.validatedAt ?? null,
    credential.updatedAt,
    credential.id,
  )
}

export function setModelCredentialValidation(db, id, result) {
  db.prepare(
    `UPDATE model_credentials
     SET validation_status = ?, validation_message = ?, validated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    result.status,
    result.message ?? null,
    result.validatedAt ?? null,
    result.updatedAt ?? result.validatedAt ?? new Date().toISOString(),
    id,
  )
}

export function listAgentModels(db) {
  return db
    .prepare('SELECT * FROM agent_models ORDER BY priority ASC, display_name ASC, created_at ASC')
    .all()
    .map(toAgentModel)
}

export function getAgentModel(db, id) {
  const row = db.prepare('SELECT * FROM agent_models WHERE id = ?').get(id)
  return row ? toAgentModel(row) : null
}

export function getAgentModelByProviderModel(db, provider, modelId) {
  const row = db
    .prepare('SELECT * FROM agent_models WHERE provider = ? AND model_id = ?')
    .get(provider, modelId)
  return row ? toAgentModel(row) : null
}

export function insertAgentModel(db, model) {
  db.prepare(
    `INSERT INTO agent_models (
       id, provider, model_id, display_name, credential_id, enabled, priority, tags,
       validation_status, validation_message, validated_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    model.id,
    model.provider,
    model.modelId,
    model.displayName,
    model.credentialId,
    model.enabled ? 1 : 0,
    model.priority,
    JSON.stringify(model.tags ?? []),
    model.validationStatus ?? 'unknown',
    model.validationMessage ?? null,
    model.validatedAt ?? null,
    model.createdAt,
    model.updatedAt,
  )
}

export function updateAgentModel(db, model) {
  db.prepare(
    `UPDATE agent_models
     SET display_name = ?, enabled = ?, priority = ?, tags = ?, validation_status = ?,
         validation_message = ?, validated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    model.displayName,
    model.enabled ? 1 : 0,
    model.priority,
    JSON.stringify(model.tags ?? []),
    model.validationStatus ?? 'unknown',
    model.validationMessage ?? null,
    model.validatedAt ?? null,
    model.updatedAt,
    model.id,
  )
}

export function setAgentModelValidation(db, id, result) {
  db.prepare(
    `UPDATE agent_models
     SET validation_status = ?, validation_message = ?, validated_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    result.status,
    result.message ?? null,
    result.validatedAt ?? null,
    result.updatedAt ?? result.validatedAt ?? new Date().toISOString(),
    id,
  )
}

export function deleteAgentModel(db, id) {
  return db.prepare('DELETE FROM agent_models WHERE id = ?').run(id).changes > 0
}

export function getAgentRouting(db) {
  const row = db
    .prepare(
      'SELECT max_attempts, fallback_across_tags, attempt_timeout_seconds, updated_at FROM agent_routing WHERE id = 1',
    )
    .get()
  return toAgentRouting(row)
}

export function setAgentRouting(db, routing, updatedAt = new Date().toISOString()) {
  const normalized = normalizeRouting(routing)
  db.prepare(
    `INSERT INTO agent_routing (id, max_attempts, fallback_across_tags, attempt_timeout_seconds, updated_at)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       max_attempts = excluded.max_attempts,
       fallback_across_tags = excluded.fallback_across_tags,
       attempt_timeout_seconds = excluded.attempt_timeout_seconds,
       updated_at = excluded.updated_at`,
  ).run(
    normalized.maxAttempts ?? 0,
    normalized.fallbackAcrossTags ? 1 : 0,
    normalized.attemptTimeoutSeconds,
    updatedAt,
  )
  return { ...normalized, updatedAt }
}

export function listModelHealth(db) {
  return db
    .prepare('SELECT * FROM model_health ORDER BY provider ASC, model_id ASC, slot ASC')
    .all()
    .map(toModelHealth)
}

export function getModelHealth(db, { provider, modelId, slot }) {
  const row = db
    .prepare('SELECT * FROM model_health WHERE provider = ? AND model_id = ? AND slot = ?')
    .get(provider, modelId, slot)
  return row ? toModelHealth(row) : null
}

export function saveModelHealth(db, record) {
  const normalized = normalizeModelHealthRecord(record)
  db.prepare(
    `INSERT INTO model_health (
       provider, model_id, slot, successes, failures, consecutive_failures,
       last_outcome, last_reason, last_failure_at, cooldown_until, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider, model_id, slot) DO UPDATE SET
       successes = excluded.successes,
       failures = excluded.failures,
       consecutive_failures = excluded.consecutive_failures,
       last_outcome = excluded.last_outcome,
       last_reason = excluded.last_reason,
       last_failure_at = excluded.last_failure_at,
       cooldown_until = excluded.cooldown_until,
       updated_at = excluded.updated_at`,
  ).run(
    normalized.provider,
    normalized.modelId,
    normalized.slot,
    normalized.successes,
    normalized.failures,
    normalized.consecutiveFailures,
    normalized.lastOutcome,
    normalized.lastReason,
    normalized.lastFailureAt,
    normalized.cooldownUntil,
    normalized.updatedAt,
  )
  return normalized
}
