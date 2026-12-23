// Model health memory shared by the Node server and Cloudflare Worker.
//
// Provider failures observed at execution time are distilled into per-model
// cooldowns and counters. The router uses this memory to demote unhealthy
// models in future attempts without needing provider API keys in the hub.

export const HEALTH_COOLDOWN_SECONDS = Object.freeze({
  rate_limit: 15 * 60,
  rate_limit_daily: 6 * 60 * 60,
  transient: 2 * 60,
  timeout: 5 * 60,
  model_unavailable: 30 * 60,
  authentication: 30 * 60,
})

export const MAX_COOLDOWN_SECONDS = 24 * 60 * 60

export function modelHealthKey(provider, modelId, slot) {
  return `${provider}|${modelId}|${slot}`
}

export function cooldownSecondsForReason(reason) {
  if (typeof reason !== 'string') return 0
  return HEALTH_COOLDOWN_SECONDS[reason] ?? 0
}

/**
 * Parse a provider retry hint such as "Please retry in 14h50m18.222s",
 * "retry in 45s", or "retry in 2m30s" into bounded cooldown seconds.
 */
export function parseRetryAfterSeconds(detail) {
  if (typeof detail !== 'string' || !detail) return 0
  const match = detail.match(
    /retry\s+in\s+(?:(\d+(?:\.\d+)?)h)?\s*(?:(\d+(?:\.\d+)?)m)?\s*(?:(\d+(?:\.\d+)?)s)?/i,
  )
  if (match && (match[1] || match[2] || match[3])) {
    const hours = match[1] ? Number(match[1]) : 0
    const minutes = match[2] ? Number(match[2]) : 0
    const seconds = match[3] ? Number(match[3]) : 0
    const total = Math.ceil(hours * 3600 + minutes * 60 + seconds)
    if (Number.isFinite(total) && total > 0) {
      return Math.min(MAX_COOLDOWN_SECONDS, Math.max(60, total))
    }
  }
  if (/requests per day|daily limit|free[_ ]?tier[^\n]{0,80}per day/i.test(detail)) {
    return HEALTH_COOLDOWN_SECONDS.rate_limit_daily
  }
  return 0
}

export function isModelCoolingDown(record, nowMs = Date.now()) {
  if (!record || typeof record.cooldownUntil !== 'string' || !record.cooldownUntil) return false
  const until = Date.parse(record.cooldownUntil)
  return Number.isFinite(until) && until > nowMs
}

function emptyHealth(provider, modelId, slot) {
  return {
    provider,
    modelId,
    slot,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    lastOutcome: null,
    lastReason: null,
    lastFailureAt: null,
    cooldownUntil: null,
    updatedAt: null,
  }
}

/**
 * Apply one attempt outcome to a model's health record. Succeeded attempts
 * clear cooldowns; retryable failures set a bounded cooldown based on the
 * failure reason. Returns null when the outcome has no health effect.
 */
export function applyModelHealthOutcome(existing, attempt, nowMs = Date.now()) {
  if (!attempt || typeof attempt !== 'object') return null
  const { provider, modelId, slot, outcome } = attempt
  if (
    typeof provider !== 'string' ||
    !provider ||
    typeof modelId !== 'string' ||
    !modelId ||
    !Number.isInteger(slot) ||
    slot < 1 ||
    slot > 3
  ) {
    return null
  }
  if (outcome !== 'succeeded' && outcome !== 'failed') return null

  const nowIso = new Date(nowMs).toISOString()
  const base = existing
    ? {
        ...emptyHealth(provider, modelId, slot),
        ...existing,
        provider,
        modelId,
        slot,
      }
    : emptyHealth(provider, modelId, slot)
  const reason =
    typeof attempt.reason === 'string' && attempt.reason ? attempt.reason : outcome === 'succeeded' ? 'completed' : 'agent_error'

  if (outcome === 'succeeded') {
    return {
      ...base,
      successes: (Number.isFinite(base.successes) ? base.successes : 0) + 1,
      consecutiveFailures: 0,
      lastOutcome: 'succeeded',
      lastReason: reason,
      cooldownUntil: null,
      updatedAt: nowIso,
    }
  }

  const retryHintSeconds =
    reason === 'rate_limit' ? parseRetryAfterSeconds(attempt.detail) : 0
  const cooldownSeconds =
    retryHintSeconds > 0 ? retryHintSeconds : cooldownSecondsForReason(reason)
  return {
    ...base,
    failures: (Number.isFinite(base.failures) ? base.failures : 0) + 1,
    consecutiveFailures: (Number.isFinite(base.consecutiveFailures) ? base.consecutiveFailures : 0) + 1,
    lastOutcome: 'failed',
    lastReason: reason,
    lastFailureAt: nowIso,
    cooldownUntil:
      cooldownSeconds > 0
        ? new Date(nowMs + cooldownSeconds * 1000).toISOString()
        : base.cooldownUntil ?? null,
    updatedAt: nowIso,
  }
}
