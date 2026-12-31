import {
  normalizeModelHealthRecord,
  normalizeRouting,
  toAgentConfig,
  toAgentModel,
  toAgentRouting,
  toModelCredential,
  toModelHealth,
} from '../../server/db/shared.mjs'

export async function getAgentConfig(db) {
  const row = await db
    .prepare('SELECT provider, model, updated_at FROM agent_config WHERE id = 1')
    .first()
  return toAgentConfig(row)
}

export async function setAgentConfig(db, config) {
  await db
    .prepare(
      `INSERT INTO agent_config (id, provider, model, updated_at)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         provider = excluded.provider,
         model = excluded.model,
         updated_at = excluded.updated_at`,
    )
    .bind(config.provider, config.model, config.updatedAt)
    .run()
}

export async function listModelCredentials(db) {
  const { results } = await db
    .prepare('SELECT * FROM model_credentials ORDER BY provider ASC, slot ASC')
    .all()
  return (results ?? []).map(toModelCredential)
}

export async function getModelCredential(db, id) {
  const row = await db
    .prepare('SELECT * FROM model_credentials WHERE id = ?')
    .bind(id)
    .first()
  return row ? toModelCredential(row) : null
}

export async function insertModelCredential(db, credential) {
  await db
    .prepare(
      `INSERT INTO model_credentials (
         id, provider, slot, label, key_hint, validation_status, validation_message,
         validated_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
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
    .run()
}

export async function deleteModelCredential(db, id) {
  const result = await db
    .prepare('DELETE FROM model_credentials WHERE id = ?')
    .bind(id)
    .run()
  return result && result.meta ? result.meta.changes > 0 : false
}

export async function updateModelCredential(db, credential) {
  await db
    .prepare(
      `UPDATE model_credentials
       SET label = ?, key_hint = ?, validation_status = ?, validation_message = ?,
           validated_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      credential.label,
      credential.keyHint,
      credential.validationStatus ?? 'unknown',
      credential.validationMessage ?? null,
      credential.validatedAt ?? null,
      credential.updatedAt,
      credential.id,
    )
    .run()
}

export async function setModelCredentialValidation(db, id, result) {
  await db
    .prepare(
      `UPDATE model_credentials
       SET validation_status = ?, validation_message = ?, validated_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      result.status,
      result.message ?? null,
      result.validatedAt ?? null,
      result.updatedAt ?? result.validatedAt ?? new Date().toISOString(),
      id,
    )
    .run()
}

export async function listAgentModels(db) {
  const { results } = await db
    .prepare('SELECT * FROM agent_models ORDER BY priority ASC, display_name ASC, created_at ASC')
    .all()
  return (results ?? []).map(toAgentModel)
}

export async function getAgentModel(db, id) {
  const row = await db.prepare('SELECT * FROM agent_models WHERE id = ?').bind(id).first()
  return row ? toAgentModel(row) : null
}

export async function getAgentModelByProviderModel(db, provider, modelId) {
  const row = await db
    .prepare('SELECT * FROM agent_models WHERE provider = ? AND model_id = ?')
    .bind(provider, modelId)
    .first()
  return row ? toAgentModel(row) : null
}

export async function insertAgentModel(db, model) {
  await db
    .prepare(
      `INSERT INTO agent_models (
         id, provider, model_id, display_name, credential_id, enabled, priority, tags,
         validation_status, validation_message, validated_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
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
    .run()
}

export async function updateAgentModel(db, model) {
  await db
    .prepare(
      `UPDATE agent_models
       SET display_name = ?, enabled = ?, priority = ?, tags = ?, validation_status = ?,
           validation_message = ?, validated_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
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
    .run()
}

export async function setAgentModelValidation(db, id, result) {
  await db
    .prepare(
      `UPDATE agent_models
       SET validation_status = ?, validation_message = ?, validated_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      result.status,
      result.message ?? null,
      result.validatedAt ?? null,
      result.updatedAt ?? result.validatedAt ?? new Date().toISOString(),
      id,
    )
    .run()
}

export async function deleteAgentModel(db, id) {
  const result = await db.prepare('DELETE FROM agent_models WHERE id = ?').bind(id).run()
  return result && result.meta ? result.meta.changes > 0 : false
}

export async function getAgentRouting(db) {
  const row = await db
    .prepare(
      'SELECT max_attempts, fallback_across_tags, attempt_timeout_seconds, updated_at FROM agent_routing WHERE id = 1',
    )
    .first()
  return toAgentRouting(row)
}

export async function setAgentRouting(db, routing, updatedAt = new Date().toISOString()) {
  const normalized = normalizeRouting(routing)
  await db
    .prepare(
      `INSERT INTO agent_routing (id, max_attempts, fallback_across_tags, attempt_timeout_seconds, updated_at)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         max_attempts = excluded.max_attempts,
         fallback_across_tags = excluded.fallback_across_tags,
         attempt_timeout_seconds = excluded.attempt_timeout_seconds,
         updated_at = excluded.updated_at`,
    )
    .bind(
      normalized.maxAttempts ?? 0,
      normalized.fallbackAcrossTags ? 1 : 0,
      normalized.attemptTimeoutSeconds,
      updatedAt,
    )
    .run()
  return { ...normalized, updatedAt }
}

export async function listModelHealth(db) {
  const { results } = await db
    .prepare('SELECT * FROM model_health ORDER BY provider ASC, model_id ASC, slot ASC')
    .all()
  return (results ?? []).map(toModelHealth)
}

export async function getModelHealth(db, { provider, modelId, slot }) {
  const row = await db
    .prepare('SELECT * FROM model_health WHERE provider = ? AND model_id = ? AND slot = ?')
    .bind(provider, modelId, slot)
    .first()
  return row ? toModelHealth(row) : null
}

export async function saveModelHealth(db, record) {
  const normalized = normalizeModelHealthRecord(record)
  await db
    .prepare(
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
    )
    .bind(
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
    .run()
  return normalized
}
