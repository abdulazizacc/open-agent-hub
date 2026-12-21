// Model pool routing policy.
//
// The hub decides which enabled models a task may use, in order, and sends only
// non-secret model ids and provider/slot references to GitHub Actions. Provider
// keys stay in Actions secrets and are never part of a routing plan.

export const MODEL_TAGS = Object.freeze([
  'general',
  'coding',
  'planning',
  'fast',
  'simple',
  'review',
  'docs',
])

export const MAX_ATTEMPTS_LIMIT = 5
export const MIN_ATTEMPT_TIMEOUT_SECONDS = 30
export const MAX_ATTEMPT_TIMEOUT_SECONDS = 3600

export const DEFAULT_ROUTING = Object.freeze({
  maxAttempts: 3,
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
])

// Model unavailability and a missing key fall back to the next configured
// model; invalid credentials, bad input, and unknown agent errors do not.
const RETRYABLE_ATTEMPT_REASONS = new Set([
  'rate_limit',
  'transient',
  'timeout',
  'model_unavailable',
  'missing_key',
])

function clampInt(value, min, max, fallback) {
  if (!Number.isInteger(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function normalizeRouting(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    maxAttempts: clampInt(source.maxAttempts, 1, MAX_ATTEMPTS_LIMIT, DEFAULT_ROUTING.maxAttempts),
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

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return []
  return tags.filter((tag) => typeof tag === 'string')
}

/**
 * Build an ordered, bounded list of model attempts for one task.
 *
 * Enabled models whose credential exists and whose capability tags match the
 * task come first (by priority). Remaining enabled models follow only when
 * fallbackAcrossTags is enabled. `legacyConfig` keeps an already-saved
 * single-model setting usable until the model pool has models.
 */
export function buildRoutingPlan({
  models = [],
  credentials = [],
  routing = DEFAULT_ROUTING,
  prompt = '',
  legacyConfig = null,
} = {}) {
  const settings = normalizeRouting(routing)
  const taskTags = deriveTaskTags(prompt)
  const credentialIds = new Set(credentials.map((credential) => credential.id))
  const credentialsById = new Map(credentials.map((credential) => [credential.id, credential]))
  const candidates = []

  for (const model of models) {
    if (!model || model.enabled === false) continue
    const credential = credentialsById.get(model.credentialId)
    if (!credential || !credentialIds.has(credential.id)) continue
    if (credential.provider !== model.provider) continue
    if (credential.validationStatus === 'invalid') continue
    const tags = normalizeTags(model.tags)
    candidates.push({
      modelId: model.modelId,
      provider: model.provider,
      slot: credential.slot,
      displayName: model.displayName || model.modelId,
      priority: Number.isFinite(model.priority) ? model.priority : 100,
      tags,
      matched: modelHasTagMatch(tags, taskTags),
      matchedTags: matchedTags(tags, taskTags),
    })
  }
  candidates.sort(priorityThenName)

  const matching = candidates.filter((candidate) => candidate.matched)
  const others = settings.fallbackAcrossTags ? candidates.filter((candidate) => !candidate.matched) : []

  const attempts = [...matching, ...others].slice(0, settings.maxAttempts).map((candidate) => ({
    modelId: candidate.modelId,
    provider: candidate.provider,
    slot: candidate.slot,
    displayName: candidate.displayName,
    reason:
      taskTags.length === 0
        ? 'priority order'
        : candidate.matched && candidate.matchedTags.length > 0
          ? `capability:${candidate.matchedTags.join(',')}`
          : candidate.matched
            ? 'general capability'
            : 'priority fallback',
  }))

  if (attempts.length === 0 && models.length === 0 && legacyConfig?.provider && legacyConfig?.model) {
    attempts.push({
      modelId: legacyConfig.model,
      provider: legacyConfig.provider,
      slot: 1,
      displayName: legacyConfig.model,
      reason: 'legacy active model',
    })
  }

  return {
    taskTags,
    maxAttempts: settings.maxAttempts,
    timeoutSeconds: settings.attemptTimeoutSeconds,
    attempts,
  }
}

export function classifyProviderFailure(input) {
  const text = typeof input === 'string' ? input : String(input ?? '')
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
    /(rate.?limit|too many requests|\b429\b|resource[_ ]?exhausted|quota exceeded|requests per minute|tokens per minute)/i.test(
      text,
    )
  ) {
    return 'rate_limit'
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
  return 'agent_error'
}

export function isRetryableAttemptReason(reason) {
  return RETRYABLE_ATTEMPT_REASONS.has(reason)
}

/**
 * Execute a routing plan with an injected attempt runner. Stops on the first
 * success, on non-retryable failures, and after the bounded attempt limit.
 * Timeouts and transient/rate-limit failures fall back to the next attempt.
 */
export async function runModelPlan({
  plan,
  runAttempt,
  classifyFailure = classifyProviderFailure,
  maxAttemptsLimit = MAX_ATTEMPTS_LIMIT,
}) {
  const planned = Array.isArray(plan?.attempts) ? plan.attempts : []
  const requested = Number.isInteger(plan?.maxAttempts) ? plan.maxAttempts : planned.length
  const limit = Math.min(
    clampInt(requested, 1, maxAttemptsLimit, maxAttemptsLimit),
    planned.length,
    maxAttemptsLimit,
  )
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
    if (!isRetryableAttemptReason(reason)) {
      return { selectedModel: null, attempts, stoppedOnNonRetryable: true }
    }
  }

  return { selectedModel: null, attempts, stoppedOnNonRetryable: false }
}
