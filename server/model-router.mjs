// Model pool routing policy.
//
// The hub decides which enabled models a task may use, in order, and sends only
// non-secret model ids and provider/slot references to GitHub Actions. Provider
// keys stay in Actions secrets and are never part of a routing plan.

import {
  getModelProvider,
  isValidCredentialSlot,
  isValidModelForProvider,
} from './model-providers.mjs'
import { isModelCoolingDown, modelHealthKey } from './model-health.mjs'

export const MODEL_TAGS = Object.freeze([
  'general',
  'coding',
  'planning',
  'fast',
  'simple',
  'review',
  'docs',
])

// Kept as an export for callers compiled against older versions.  Runs are no
// longer capped by a configured attempt count; the plan is bounded only by the
// number of eligible models and the watchdog budget.
export const MAX_ATTEMPTS_LIMIT = Number.MAX_SAFE_INTEGER
export const MAX_PLAN_CANDIDATES = 1000
export const MIN_ATTEMPT_TIMEOUT_SECONDS = 30
export const MAX_ATTEMPT_TIMEOUT_SECONDS = 3600
// Keep the total watchdog budget below the 150-minute agent step so the runner
// can classify failures and report back before GitHub cancels the job.
export const MAX_TOTAL_ATTEMPT_SECONDS = 8400

export const DEFAULT_ROUTING = Object.freeze({
  maxAttempts: null,
  fallbackAcrossTags: true,
  attemptTimeoutSeconds: 1800,
})

export const ATTEMPT_REASONS = Object.freeze([
  'rate_limit',
  'transient',
  'timeout',
  'authentication',
  'model_unavailable',
  'user_input',
  'agent_error',
  'missing_key',
  'authentication',
  'provider_error',
])

// Model unavailability and a missing key fall back to the next configured
// model; invalid credentials, bad input, and unknown agent errors do not.
const RETRYABLE_ATTEMPT_REASONS = new Set([
  'rate_limit',
  'transient',
  'timeout',
  'model_unavailable',
  'missing_key',
  'authentication',
  'provider_error',
])

function clampInt(value, min, max, fallback) {
  if (!Number.isInteger(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function isAttemptBudgetExceeded({ maxAttempts, attemptTimeoutSeconds }) {
  return (
    Number.isInteger(maxAttempts) &&
    Number.isInteger(attemptTimeoutSeconds) &&
    maxAttempts * attemptTimeoutSeconds > MAX_TOTAL_ATTEMPT_SECONDS
  )
}

export function normalizeRouting(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    maxAttempts: Number.isInteger(source.maxAttempts) && source.maxAttempts > 0 ? source.maxAttempts : null,
    fallbackAcrossTags:
      typeof source.fallbackAcrossTags === 'boolean'
        ? source.fallbackAcrossTags
        : DEFAULT_ROUTING.fallbackAcrossTags,
    attemptTimeoutSeconds: clampInt(
      source.attemptTimeoutSeconds,
      MIN_ATTEMPT_TIMEOUT_SECONDS,
      MAX_ATTEMPT_TIMEOUT_SECONDS,
      DEFAULT_ROUTING.attemptTimeoutSeconds,
    ),
  }
}

export function deriveTaskTags(prompt) {
  if (typeof prompt !== 'string') return []
  const text = prompt.trim()
  if (!text) return []
  const tags = new Set()
  if (/\b(plan|design|architect|architecture|roadmap|spec|specification|proposal|investigate|analy[sz]e|research|outline|strategy)\b/i.test(text)) {
    tags.add('planning')
  }
  if (/\b(code|implement|fix|bug|refactor|test|tests|feature|function|component|api|debug|patch|typescript|javascript|python|build|migrate|upgrade|update|add|create|remove|delete|endpoint|database|schema|ui)\b/i.test(text)) {
    tags.add('coding')
  }
  if (/\b(quick|simple|small|typo|rename|format|formatting|short)\b/i.test(text) || text.length <= 120) {
    tags.add('fast')
  }
  if (/\b(quick|simple|small|typo|rename|format|formatting)\b/i.test(text)) {
    tags.add('simple')
  }
  if (/\b(review|audit|inspect|check|lint)\b/i.test(text)) {
    tags.add('review')
  }
  if (/\b(docs?|documentation|readme|comment|comments)\b/i.test(text)) {
    tags.add('docs')
  }
  return [...tags]
}

function modelHasTagMatch(tags, taskTags) {
  if (taskTags.length === 0) return true
  if (tags.length === 0 || tags.includes('general')) return true
  return taskTags.some((tag) => tags.includes(tag))
}

function matchedTags(tags, taskTags) {
  if (taskTags.length === 0) return []
  if (tags.length === 0 || tags.includes('general')) return []
  return taskTags.filter((tag) => tags.includes(tag))
}

function priorityThenName(a, b) {
  return (
    a.priority - b.priority ||
    a.displayName.localeCompare(b.displayName) ||
    a.modelId.localeCompare(b.modelId)
  )
}

function stableHash(value) {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619)
  }
  return hash >>> 0
}

function healthLookup(health) {
  const byKey = new Map()
  if (!Array.isArray(health)) return byKey
  for (const record of health) {
    if (!record || typeof record !== 'object') continue
    if (
      typeof record.provider !== 'string' ||
      typeof record.modelId !== 'string' ||
      !Number.isInteger(record.slot)
    ) {
      continue
    }
    byKey.set(modelHealthKey(record.provider, record.modelId, record.slot), record)
  }
  return byKey
}

/**
 * Compute a reliability penalty for a model from its health history.
 * Models with no history return 0 (neutral). Repeated consecutive failures
 * increase the penalty so unreliable models yield to healthier peers even
 * after a cooldown expires.
 */
export function computeHealthPenalty(record) {
  if (!record || typeof record !== 'object') return 0
  const consecutive = Number.isFinite(record.consecutiveFailures) ? record.consecutiveFailures : 0
  const successes = Number.isFinite(record.successes) ? record.successes : 0
  const failures = Number.isFinite(record.failures) ? record.failures : 0
  const total = successes + failures
  const failureRatePenalty = total >= 2 ? Math.round((failures / total) * 20) : 0
  return consecutive * 25 + failureRatePenalty
}

/**
 * Order routing candidates with healthy models first, then specific task-tag
 * matches, general matches, and health/reliability scoring combined with priority, and
 * display/model name. When `avoidProviders` is provided, candidates from other
 * providers are preferred over providers that just hit a rate limit/auth issue
 * in the current run. Models in an active cooldown are demoted (ordered by
 * earliest expiry) but remain eligible as a last resort.
 */
export function orderRoutingCandidates(
  candidates = [],
  { health = [], now = Date.now(), avoidProviders = [], taskSeed = '' } = {},
) {
  const byKey = healthLookup(health)
  const avoided = new Set(Array.isArray(avoidProviders) ? avoidProviders : [])
  return candidates
    .map((candidate) => {
      const record = byKey.get(
        modelHealthKey(candidate.provider, candidate.modelId, candidate.slot),
      )
      const coolingDown = isModelCoolingDown(record, now)
      const cooldownUntilMs =
        coolingDown && record?.cooldownUntil ? Date.parse(record.cooldownUntil) : 0
      const penalty = computeHealthPenalty(record)
      return {
        candidate,
        coolingDown,
        cooldownUntilMs,
        avoided: avoided.has(candidate.provider),
        effectiveScore: candidate.priority + penalty,
      }
    })
    .sort((a, b) => {
      if (a.coolingDown !== b.coolingDown) return a.coolingDown ? 1 : -1
      if (a.coolingDown && b.coolingDown && a.cooldownUntilMs !== b.cooldownUntilMs) {
        return a.cooldownUntilMs - b.cooldownUntilMs
      }
      if (a.avoided !== b.avoided) return a.avoided ? 1 : -1
      if (Boolean(a.candidate.matched) !== Boolean(b.candidate.matched)) {
        return a.candidate.matched ? -1 : 1
      }
      if (Boolean(a.candidate.matchedTags?.length) !== Boolean(b.candidate.matchedTags?.length)) {
        return a.candidate.matchedTags?.length ? -1 : 1
      }
      return (
        a.effectiveScore - b.effectiveScore ||
        (taskSeed
          ? stableHash(`${taskSeed}:${a.candidate.modelId}`) - stableHash(`${taskSeed}:${b.candidate.modelId}`)
          : 0) ||
        priorityThenName(a.candidate, b.candidate)
      )
    })
    .map((entry) => entry.candidate)
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return []
  return tags.filter((tag) => typeof tag === 'string')
}

/**
 * Build an ordered, bounded list of model attempts for one task.
 *
 * Enabled models whose credential metadata is valid and whose capability tags
 * match the task come first (by priority). Remaining enabled models follow
 * only when fallbackAcrossTags is enabled. `legacyConfig` keeps an
 * already-saved single-model setting usable until the model pool has models.
 *
 * The returned plan is a per-run snapshot: callers build it when a run starts
 * and must not rebuild or mutate it for a run that is already executing.
 * `diagnostics` explains why entries were skipped so callers can return
 * actionable errors without exposing credential values.
 */
export function buildRoutingPlan({
  models = [],
  credentials = [],
  routing = DEFAULT_ROUTING,
  prompt = '',
  legacyConfig = null,
  health = [],
  now = Date.now(),
} = {}) {
  const settings = normalizeRouting(routing)
  const taskTags = deriveTaskTags(prompt)
  const credentialIds = new Set(credentials.map((credential) => credential.id))
  const credentialsById = new Map(credentials.map((credential) => [credential.id, credential]))
  const candidates = []
  const diagnostics = {
    totalModels: Array.isArray(models) ? models.length : 0,
    enabledModels: 0,
    eligibleModels: 0,
    skipped: {
      disabled: 0,
      unsupported_provider: 0,
      invalid_model: 0,
      invalid_model_status: 0,
      missing_credential: 0,
      invalid_credential: 0,
      invalid_credential_slot: 0,
      provider_mismatch: 0,
    },
    invalidCredentials: [],
  }

  for (const model of models) {
    if (!model) continue
    if (model.enabled === false || model.enabled === 0) {
      diagnostics.skipped.disabled += 1
      continue
    }
    diagnostics.enabledModels += 1
    const provider = getModelProvider(model.provider)
    if (!provider) {
      diagnostics.skipped.unsupported_provider += 1
      continue
    }
    if (!isValidModelForProvider(provider.id, model.modelId)) {
      diagnostics.skipped.invalid_model += 1
      continue
    }
    if (model.validationStatus === 'invalid') {
      diagnostics.skipped.invalid_model_status += 1
      continue
    }
    const credential = credentialsById.get(model.credentialId)
    if (!credential || !credentialIds.has(credential.id)) {
      diagnostics.skipped.missing_credential += 1
      continue
    }
    if (credential.provider !== provider.id) {
      diagnostics.skipped.provider_mismatch += 1
      continue
    }
    if (!isValidCredentialSlot(credential.slot)) {
      diagnostics.skipped.invalid_credential_slot += 1
      continue
    }
    if (credential.validationStatus === 'invalid') {
      diagnostics.skipped.invalid_credential += 1
      if (
        !diagnostics.invalidCredentials.some(
          (entry) => entry.provider === provider.id && entry.slot === credential.slot,
        )
      ) {
        diagnostics.invalidCredentials.push({
          provider: provider.id,
          label: provider.label,
          slot: credential.slot,
        })
      }
      continue
    }
    diagnostics.eligibleModels += 1
    const tags = normalizeTags(model.tags)
    candidates.push({
      modelId: model.modelId,
      provider: provider.id,
      slot: credential.slot,
      displayName: model.displayName || model.modelId,
      priority:
        Number.isInteger(model.priority) && model.priority >= 0 && model.priority <= 9999
          ? model.priority
          : 100,
      tags,
      matched: modelHasTagMatch(tags, taskTags),
      matchedTags: matchedTags(tags, taskTags),
    })
  }
  const ordered = orderRoutingCandidates(candidates, { health, now, taskSeed: prompt })
  const eligible = settings.fallbackAcrossTags
    ? ordered
    : ordered.filter((candidate) => candidate.matched)
  const reasonFor = (candidate) =>
    candidate.reason ??
    (taskTags.length === 0
      ? 'priority order'
      : candidate.matched && candidate.matchedTags.length > 0
        ? `capability:${candidate.matchedTags.join(',')}`
        : candidate.matched
          ? 'general capability'
          : 'priority fallback')

  const toAttempt = (candidate) => ({
    modelId: candidate.modelId,
    provider: candidate.provider,
    slot: candidate.slot,
    displayName: candidate.displayName,
    reason: reasonFor(candidate),
  })

  // Every eligible model is planned. The runner divides the remaining
  // watchdog budget at attempt time, so unused time is naturally available to
  // later models.
  const attempts = eligible.map(toAttempt)
  const planCandidates = eligible
    .slice(0, MAX_PLAN_CANDIDATES)
    .map((candidate) => ({
      ...toAttempt(candidate),
      priority: candidate.priority,
      matched: Boolean(candidate.matched),
    }))

  const usedLegacy = attempts.length === 0 && models.length === 0
  if (usedLegacy && legacyConfig?.provider && legacyConfig?.model) {
    const provider = getModelProvider(legacyConfig.provider)
    if (provider && isValidModelForProvider(provider.id, legacyConfig.model)) {
      const legacyAttempt = {
        modelId: legacyConfig.model,
        provider: provider.id,
        slot: 1,
        displayName: legacyConfig.model,
        reason: 'legacy active model',
      }
      attempts.push(legacyAttempt)
      planCandidates.push({ ...legacyAttempt, priority: 100, matched: true })
    }
  }

  return {
    taskTags,
    maxAttempts: attempts.length,
    timeoutSeconds: settings.attemptTimeoutSeconds,
    attempts,
    candidates: planCandidates.slice(0, MAX_PLAN_CANDIDATES),
    diagnostics,
  }
}

function pluralModels(count) {
  return `${count} enabled model${count === 1 ? '' : 's'}`
}

/**
 * Explain why a routing plan has no eligible attempts, in actionable terms.
 * Never includes credential values or key hints.
 */
export function describeEmptyRoutingPlan(plan) {
  const fallback =
    'No enabled model with a saved provider API key is available. Add a provider key and at least one enabled model in API keys.'
  const diagnostics = plan?.diagnostics
  if (!diagnostics || typeof diagnostics !== 'object') return fallback
  if (diagnostics.totalModels === 0) {
    return 'No enabled model is configured in the model pool. Add at least one enabled model and save its provider API key in API keys, then start the run again.'
  }
  if (diagnostics.enabledModels === 0) {
    return 'No enabled model is available. Enable at least one model in API keys, then start the run again.'
  }
  const skipped = diagnostics.skipped ?? {}
  const issues = []
  if (skipped.invalid_credential > 0) {
    const targets =
      Array.isArray(diagnostics.invalidCredentials) && diagnostics.invalidCredentials.length > 0
        ? diagnostics.invalidCredentials
            .map((entry) => `${entry.label} key slot ${entry.slot}`)
            .join(', ')
        : 'a saved provider key'
    issues.push(`The ${targets} is marked invalid; save a valid API key in API keys`)
  }
  if (skipped.missing_credential > 0) {
    issues.push(
      `${pluralModels(skipped.missing_credential)} reference a missing credential; choose a saved provider credential for each model in API keys`,
    )
  }
  if (skipped.provider_mismatch > 0) {
    issues.push(
      `${pluralModels(skipped.provider_mismatch)} use a credential from a different provider; choose a matching credential in API keys`,
    )
  }
  if (skipped.invalid_credential_slot > 0) {
    issues.push(
      `${pluralModels(skipped.invalid_credential_slot)} use an invalid credential slot; save the provider key again in API keys`,
    )
  }
  if (skipped.unsupported_provider > 0) {
    issues.push(
      `${pluralModels(skipped.unsupported_provider)} use an unsupported provider; reconfigure them in API keys`,
    )
  }
  if (skipped.invalid_model > 0) {
    issues.push(
      `${pluralModels(skipped.invalid_model)} have an invalid model id; update the model in API keys`,
    )
  }
  if (skipped.invalid_model_status > 0) {
    issues.push(
      `${pluralModels(skipped.invalid_model_status)} are marked unavailable; add a current model or refresh the provider catalog in API keys`,
    )
  }
  if (issues.length > 0 && diagnostics.eligibleModels === 0) {
    return `No enabled model is eligible to run. ${issues.join('. ')}. Then start the run again.`
  }
  if (diagnostics.eligibleModels > 0) {
    const tags =
      Array.isArray(plan?.taskTags) && plan.taskTags.length > 0
        ? plan.taskTags.join(', ')
        : 'general'
    return `No enabled model matches this task's capability tags (${tags}) and fallback across tags is disabled. Enable a model with a matching tag, turn on fallback across tags in API keys, or adjust routing.`
  }
  return fallback
}

export function classifyProviderFailure(input) {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const structured = input.errorType ?? input.type ?? input.status
    if (typeof structured === 'string' || typeof structured === 'number') {
      const normalized = String(structured).toLowerCase().replace(/[ -]/g, '_')
      if (['rate_limit', 'rate_limited', '429'].includes(normalized)) return 'rate_limit'
      if (['timeout', 'timed_out'].includes(normalized)) return 'timeout'
      if (['missing_key', 'model_unavailable', 'user_input', 'authentication', 'provider_error'].includes(normalized)) return normalized
      if (['transient', 'socket_closed', 'connection_reset'].includes(normalized)) return 'transient'
    }
  }
  const text = typeof input === 'string' ? input : String(input ?? '')
  // Check rate-limit and quota-exceeded signals BEFORE authentication: free-tier
  // quota errors (e.g. Google Gemini 429 RESOURCE_EXHAUSTED) frequently include
  // plan/billing guidance that would otherwise stop fallback early.
  if (
    /(rate.?limit|too many requests|\b429\b|resource[_ ]?exhausted|quota exceeded|requests per (?:minute|day|second|hour)|tokens per (?:minute|day|second|hour)|daily limit exceeded|free[_ ]?tier[^\n]{0,80}(?:limit|quota|exceeded)|please retry in\s+\d)/i.test(
      text,
    )
  ) {
    return 'rate_limit'
  }
  if (
    /(invalid[_ ]?api[_ ]?key|api key (?:not valid|is invalid|was rejected)|incorrect api key|authentication[_ ]?error|authentication failed|unauthori[sz]ed|\b401\b|\b403\b|insufficient[_ ]?(?:credits|quota)|insufficient balance|billing)/i.test(
      text,
    )
  ) {
    return 'authentication'
  }
  if (
    /(model[^\n]{0,60}(?:not found|does not exist|not available|unavailable|not supported|unsupported)|unknown model|invalid model|\b404\b)/i.test(
      text,
    )
  ) {
    return 'model_unavailable'
  }
  if (
    /(service unavailable|overloaded|temporarily unavailable|try again later|backend error|internal server error|\b500\b|\b502\b|\b503\b|\b504\b|timed? ?out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|socket hang up|network error|fetch failed)/i.test(
      text,
    )
  ) {
    return 'transient'
  }
  if (/(context length|maximum context|context window|too many tokens|bad request|\b400\b|invalid (?:request|argument|input)|validation failed)/i.test(text)) {
    return 'user_input'
  }
  return 'provider_error'
}

export function isRetryableAttemptReason(reason) {
  return RETRYABLE_ATTEMPT_REASONS.has(reason)
}

/**
 * Execute a routing plan with an injected attempt runner. Stops on the first
 * success or an invalid task; opaque provider failures continue to fallback.
 * Timeouts and transient/rate-limit failures fall back to the next attempt.
 */
export async function runModelPlan({
  plan,
  runAttempt,
  classifyFailure = classifyProviderFailure,
  maxAttemptsLimit = Number.MAX_SAFE_INTEGER,
}) {
  const planned = Array.isArray(plan?.attempts) ? plan.attempts : []
  const limit = Math.min(planned.length, maxAttemptsLimit)
  const attempts = []

  for (let index = 0; index < limit; index += 1) {
    const attempt = planned[index]
    let result
    try {
      result = await runAttempt(attempt)
    } catch (error) {
      result = {
        ok: false,
        output: error instanceof Error ? error.message : String(error),
        timedOut: false,
      }
    }
    if (result?.ok) {
      attempts.push({ modelId: attempt.modelId, provider: attempt.provider, outcome: 'succeeded' })
      return { selectedModel: attempt.modelId, attempts, stoppedOnNonRetryable: false }
    }
    if (result?.skippedReason) {
      const reason =
        typeof result.skippedReason === 'string' ? result.skippedReason : 'missing_key'
      attempts.push({
        modelId: attempt.modelId,
        provider: attempt.provider,
        outcome: 'failed',
        reason,
      })
      if (!isRetryableAttemptReason(reason)) {
        return { selectedModel: null, attempts, stoppedOnNonRetryable: true }
      }
      continue
    }
    const reason =
      result?.timedOut || result?.exitCode === 124
        ? 'timeout'
        : classifyFailure(result?.output ?? '')
    attempts.push({
      modelId: attempt.modelId,
      provider: attempt.provider,
      outcome: 'failed',
      reason,
    })
    if (reason === 'user_input') {
      return { selectedModel: null, attempts, stoppedOnNonRetryable: true }
    }
  }

  return { selectedModel: null, attempts, stoppedOnNonRetryable: false }
}
