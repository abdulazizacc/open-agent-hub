import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_ROUTING,
  MAX_ATTEMPTS_LIMIT,
  MAX_TOTAL_ATTEMPT_SECONDS,
  buildRoutingPlan,
  classifyProviderFailure,
  deriveTaskTags,
  describeEmptyRoutingPlan,
  isAttemptBudgetExceeded,
  isRetryableAttemptReason,
  normalizeRouting,
  runModelPlan,
} from '../server/model-router.mjs'
import {
  applyModelHealthOutcome,
  cooldownSecondsForReason,
  isModelCoolingDown,
  modelHealthKey,
} from '../server/model-health.mjs'

const CREDENTIALS = [
  { id: 'mcr_or_1', provider: 'openrouter', slot: 1, validationStatus: 'unknown' },
  { id: 'mcr_or_2', provider: 'openrouter', slot: 2, validationStatus: 'unknown' },
  { id: 'mcr_gemini_1', provider: 'gemini', slot: 1, validationStatus: 'unknown' },
]

function model(overrides) {
  return {
    id: `mdl_${overrides.modelId}`,
    provider: 'openrouter',
    modelId: 'openrouter/deepseek/deepseek-v4.1-flash',
    displayName: 'Model',
    credentialId: 'mcr_or_1',
    enabled: true,
    priority: 100,
    tags: ['general'],
    ...overrides,
  }
}

test('deriveTaskTags classifies common task types', () => {
  assert.deepEqual(deriveTaskTags(''), [])
  assert.ok(deriveTaskTags('Plan the architecture and investigate options').includes('planning'))
  assert.ok(deriveTaskTags('Fix the bug in this TypeScript component').includes('coding'))
  assert.ok(deriveTaskTags('quick rename').includes('fast'))
  assert.ok(deriveTaskTags('quick rename').includes('simple'))
  assert.ok(deriveTaskTags('Review the pull request changes').includes('review'))
  assert.ok(deriveTaskTags('Update the README documentation').includes('docs'))
})

test('normalizeRouting preserves timeout and does not cap model count', () => {
  assert.deepEqual(normalizeRouting(null), DEFAULT_ROUTING)
  assert.deepEqual(
    normalizeRouting({ maxAttempts: 99, fallbackAcrossTags: false, attemptTimeoutSeconds: 5 }),
    {
      maxAttempts: 99,
      fallbackAcrossTags: false,
      attemptTimeoutSeconds: 30,
    },
  )
  assert.deepEqual(
    normalizeRouting({ maxAttempts: 0, attemptTimeoutSeconds: 999999 }),
    {
      maxAttempts: null,
      fallbackAcrossTags: true,
      attemptTimeoutSeconds: 3600,
    },
  )
  assert.equal(normalizeRouting({ maxAttempts: 'three' }).maxAttempts, DEFAULT_ROUTING.maxAttempts)
})

test('buildRoutingPlan includes every eligible model within the watchdog plan', () => {
  const plan = buildRoutingPlan({
    prompt: 'Implement the feature and add tests',
    credentials: CREDENTIALS,
    routing: { maxAttempts: 5, fallbackAcrossTags: true, attemptTimeoutSeconds: 3600 },
    models: Array.from({ length: 5 }, (_, index) =>
      model({
        modelId: `openrouter/budget/model-${index + 1}`,
        displayName: `Budget ${index + 1}`,
        priority: index + 1,
        tags: ['coding'],
      }),
    ),
  })
  assert.equal(Math.floor(MAX_TOTAL_ATTEMPT_SECONDS / 3600), 2)
  assert.equal(plan.maxAttempts, 5)
  assert.equal(plan.attempts.length, 5)
  assert.equal(isAttemptBudgetExceeded({ maxAttempts: 5, attemptTimeoutSeconds: 3600 }), true)
  assert.equal(isAttemptBudgetExceeded({ maxAttempts: 2, attemptTimeoutSeconds: 1800 }), false)
})

test('buildRoutingPlan orders enabled models by capability tags and priority within limits', () => {
  const plan = buildRoutingPlan({
    prompt: 'Implement the feature and add tests',
    credentials: [
      ...CREDENTIALS,
      { id: 'mcr_invalid', provider: 'openrouter', slot: 3, validationStatus: 'invalid' },
    ],
    routing: { maxAttempts: 3, fallbackAcrossTags: false, attemptTimeoutSeconds: 600 },
    models: [
      model({
        modelId: 'openrouter/planning/only',
        displayName: 'Planner',
        priority: 1,
        tags: ['planning'],
      }),
      model({
        modelId: 'openrouter/disabled/model',
        displayName: 'Disabled',
        priority: 1,
        tags: ['coding'],
        enabled: false,
      }),
      model({
        modelId: 'openrouter/coding/second',
        displayName: 'Coding Second',
        priority: 20,
        tags: ['coding'],
      }),
      model({
        modelId: 'openrouter/coding/first',
        displayName: 'Coding First',
        priority: 10,
        credentialId: 'mcr_or_2',
        tags: ['coding', 'review'],
      }),
      model({
        provider: 'gemini',
        modelId: 'google/gemini-3.8-flash',
        displayName: 'Gemini General',
        priority: 5,
        credentialId: 'mcr_gemini_1',
        tags: ['general'],
      }),
      model({
        modelId: 'openrouter/missing-credential',
        displayName: 'No credential',
        priority: 1,
        credentialId: 'mcr_gone',
        tags: ['coding'],
      }),
      model({
        modelId: 'openrouter/invalid-credential',
        displayName: 'Invalid credential',
        priority: 1,
        credentialId: 'mcr_invalid',
        tags: ['coding'],
      }),
    ].concat([]),
  })

  assert.ok(plan.taskTags.includes('coding'))
  assert.equal(plan.maxAttempts, 3)
  assert.equal(plan.timeoutSeconds, 600)
  // Specific task tags lead general models, then priority orders peers.
  assert.deepEqual(
    plan.attempts.map((attempt) => [attempt.modelId, attempt.slot, attempt.reason]),
    [
      ['openrouter/coding/first', 2, 'capability:coding'],
      ['openrouter/coding/second', 1, 'capability:coding'],
      ['google/gemini-3.8-flash', 1, 'general capability'],
    ],
  )
})

test('buildRoutingPlan can fall back across unmatched tags', () => {
  const config = {
    prompt: 'Write user documentation for onboarding',
    credentials: CREDENTIALS,
    routing: { maxAttempts: 2, fallbackAcrossTags: true, attemptTimeoutSeconds: 1800 },
    models: [
      model({
        modelId: 'openrouter/planning/one',
        displayName: 'Planner',
        priority: 1,
        tags: ['planning'],
      }),
      model({
        provider: 'gemini',
        modelId: 'google/gemini-3.8-flash',
        displayName: 'Docs',
        priority: 5,
        credentialId: 'mcr_gemini_1',
        tags: ['docs'],
      }),
      model({
        modelId: 'openrouter/coding/two',
        displayName: 'Coder',
        priority: 10,
        tags: ['coding'],
      }),
    ],
  }
  const withFallback = buildRoutingPlan(config)
  assert.deepEqual(
    withFallback.attempts.map((attempt) => attempt.modelId),
    ['google/gemini-3.8-flash', 'openrouter/planning/one', 'openrouter/coding/two'],
  )
  assert.equal(withFallback.attempts[0].reason, 'capability:docs')
  assert.equal(withFallback.attempts[1].reason, 'priority fallback')

  const withoutFallback = buildRoutingPlan({
    ...config,
    routing: { ...config.routing, fallbackAcrossTags: false },
  })
  assert.deepEqual(
    withoutFallback.attempts.map((attempt) => attempt.modelId),
    ['google/gemini-3.8-flash'],
  )
})

test('equal-priority general models rotate deterministically across tasks', () => {
  const models = ['alpha', 'bravo', 'charlie'].map((name) => model({
    modelId: `openrouter/example/${name}:free`, displayName: name,
    priority: 100, tags: ['general'],
  }))
  const firstChoices = new Set()
  for (const prompt of ['Fix the login button', 'Write onboarding docs', 'Investigate a slow query', 'Add a test']) {
    const input = { prompt, models, credentials: CREDENTIALS }
    const first = buildRoutingPlan(input).attempts[0].modelId
    assert.equal(buildRoutingPlan(input).attempts[0].modelId, first)
    firstChoices.add(first)
  }
  assert.ok(firstChoices.size > 1)
})

test('buildRoutingPlan skips a mismatched provider credential and uses legacy config only when the pool is empty', () => {
  const mismatched = buildRoutingPlan({
    prompt: 'Quick rename',
    credentials: CREDENTIALS,
    models: [
      model({
        provider: 'gemini',
        modelId: 'google/gemini-3.8-flash',
        credentialId: 'mcr_or_1',
      }),
    ],
    legacyConfig: {
      provider: 'openrouter',
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
    },
  })
  assert.deepEqual(mismatched.attempts, [])

  const legacyOnly = buildRoutingPlan({
    prompt: 'Quick rename',
    credentials: CREDENTIALS,
    models: [],
    legacyConfig: {
      provider: 'openrouter',
      model: 'openrouter/deepseek/deepseek-v4.1-flash',
    },
  })
  assert.deepEqual(
    legacyOnly.attempts.map((attempt) => attempt.modelId),
    ['openrouter/deepseek/deepseek-v4.1-flash'],
  )
  assert.equal(legacyOnly.attempts[0].reason, 'legacy active model')

  const configured = buildRoutingPlan({
    prompt: 'Quick rename',
    credentials: CREDENTIALS,
    models: [model({ modelId: 'openrouter/current/model', tags: ['fast'] })],
    legacyConfig: {
      provider: 'gemini',
      model: 'google/gemini-3.8-flash',
    },
  })
  assert.deepEqual(
    configured.attempts.map((attempt) => attempt.modelId),
    ['openrouter/current/model'],
  )
})

test('classifyProviderFailure separates retryable provider failures from configuration and input errors', () => {
  assert.equal(classifyProviderFailure('HTTP 429 Too Many Requests'), 'rate_limit')
  assert.equal(classifyProviderFailure('model rate-limit exceeded'), 'rate_limit')
  assert.equal(
    classifyProviderFailure(
      'Check your plan and billing details. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-3.8-flash, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h50m18.222702523s.',
    ),
    'rate_limit',
  )
  assert.equal(classifyProviderFailure('503 Service Unavailable'), 'transient')
  assert.equal(classifyProviderFailure('fetch failed: ECONNRESET'), 'transient')
  assert.equal(
    classifyProviderFailure('The model openrouter/foo is not found'),
    'model_unavailable',
  )
  assert.equal(classifyProviderFailure('Invalid API key supplied'), 'authentication')
  assert.equal(classifyProviderFailure('401 Unauthorized'), 'authentication')
  assert.equal(classifyProviderFailure('400 Bad Request: context length exceeded'), 'user_input')
  assert.equal(classifyProviderFailure('something unexpected happened'), 'provider_error')
  assert.equal(classifyProviderFailure({ status: 429 }), 'rate_limit')
  assert.equal(classifyProviderFailure({ errorType: 'socket_closed' }), 'transient')

  assert.equal(isRetryableAttemptReason('rate_limit'), true)
  assert.equal(isRetryableAttemptReason('transient'), true)
  assert.equal(isRetryableAttemptReason('timeout'), true)
  assert.equal(isRetryableAttemptReason('model_unavailable'), true)
  assert.equal(isRetryableAttemptReason('missing_key'), true)
  assert.equal(isRetryableAttemptReason('authentication'), true)
  assert.equal(isRetryableAttemptReason('user_input'), false)
  assert.equal(isRetryableAttemptReason('provider_error'), true)
})

test('runModelPlan falls back on rate limits, transient errors, timeouts, and unavailable models', async () => {
  const plan = {
    maxAttempts: 5,
    attempts: [
      { modelId: 'openrouter/one', provider: 'openrouter', slot: 1 },
      { modelId: 'openrouter/two', provider: 'openrouter', slot: 2 },
      { modelId: 'google/three', provider: 'gemini', slot: 1 },
      { modelId: 'openrouter/four', provider: 'openrouter', slot: 1 },
      { modelId: 'google/five', provider: 'gemini', slot: 1 },
    ],
  }
  const results = [
    { ok: false, output: '429 Too Many Requests' },
    { ok: false, output: '503 Service Unavailable' },
    { ok: false, output: '', timedOut: true },
    { ok: false, output: 'Model openrouter/four not found' },
    { ok: true },
  ]
  let calls = 0
  const outcome = await runModelPlan({
    plan,
    runAttempt: async () => results[calls++],
  })
  assert.equal(calls, 5)
  assert.equal(outcome.selectedModel, 'google/five')
  assert.equal(outcome.stoppedOnNonRetryable, false)
  assert.deepEqual(
    outcome.attempts.map((attempt) => [attempt.modelId, attempt.outcome, attempt.reason]),
    [
      ['openrouter/one', 'failed', 'rate_limit'],
      ['openrouter/two', 'failed', 'transient'],
      ['google/three', 'failed', 'timeout'],
      ['openrouter/four', 'failed', 'model_unavailable'],
      ['google/five', 'succeeded', undefined],
    ],
  )
})

test('runModelPlan skips missing keys and stops immediately on non-retryable failures', async () => {
  const plan = {
    maxAttempts: 3,
    attempts: [
      { modelId: 'openrouter/one', provider: 'openrouter', slot: 1 },
      { modelId: 'google/two', provider: 'gemini', slot: 1 },
      { modelId: 'openrouter/three', provider: 'openrouter', slot: 2 },
    ],
  }

  let calls = 0
  const missingKeyThenSuccess = await runModelPlan({
    plan,
    runAttempt: async () => {
      calls += 1
      if (calls === 1) return { ok: false, skippedReason: 'missing_key' }
      return { ok: true }
    },
  })
  assert.equal(calls, 2)
  assert.equal(missingKeyThenSuccess.selectedModel, 'google/two')
  assert.equal(missingKeyThenSuccess.attempts[0].reason, 'missing_key')

  calls = 0
  const authFailure = await runModelPlan({
    plan,
    runAttempt: async () => {
      calls += 1
      return { ok: false, output: '401 Unauthorized: invalid API key' }
    },
  })
  assert.equal(calls, 3)
  assert.equal(authFailure.selectedModel, null)
  assert.equal(authFailure.stoppedOnNonRetryable, false)
  assert.equal(authFailure.attempts[0].reason, 'authentication')

  calls = 0
  const userInputFailure = await runModelPlan({
    plan,
    runAttempt: async () => {
      calls += 1
      return { ok: false, output: '400 Bad Request: context length exceeded' }
    },
  })
  assert.equal(calls, 1)
  assert.equal(userInputFailure.attempts[0].reason, 'user_input')
  assert.equal(userInputFailure.stoppedOnNonRetryable, true)
})

test('runModelPlan tries every planned model and catches thrown attempt errors', async () => {
  const plan = {
    maxAttempts: 2,
    attempts: [
      { modelId: 'openrouter/one', provider: 'openrouter', slot: 1 },
      { modelId: 'openrouter/two', provider: 'openrouter', slot: 2 },
      { modelId: 'google/three', provider: 'gemini', slot: 1 },
    ],
  }
  let calls = 0
  const outcome = await runModelPlan({
    plan,
    runAttempt: async () => {
      calls += 1
      throw new Error('spawn ETIMEDOUT')
    },
  })
  assert.equal(calls, 3)
  assert.equal(outcome.selectedModel, null)
  assert.equal(outcome.attempts.length, 3)
  assert.deepEqual(
    outcome.attempts.map((attempt) => attempt.reason),
    ['transient', 'transient', 'transient'],
  )

  let overLimitCalls = 0
  const capped = await runModelPlan({
    plan: {
      maxAttempts: 99,
      attempts: Array.from({ length: 8 }, (_, index) => ({
        modelId: `openrouter/model-${index}`,
        provider: 'openrouter',
        slot: 1,
      })),
    },
    runAttempt: async () => {
      overLimitCalls += 1
      return { ok: false, output: '429 rate limit' }
    },
  })
  assert.equal(overLimitCalls, 8)
  assert.equal(capped.attempts.length, 8)
})

test('routing diagnostics explain invalid credentials and empty eligible pools', () => {
  const invalidCredentialPlan = buildRoutingPlan({
    prompt: 'Implement the feature',
    credentials: [
      { id: 'mcr_bad', provider: 'openrouter', slot: 2, validationStatus: 'invalid' },
    ],
    models: [
      model({
        modelId: 'openrouter/z-ai/glm-5.3:free',
        credentialId: 'mcr_bad',
        tags: ['general'],
      }),
    ],
  })
  assert.equal(invalidCredentialPlan.attempts.length, 0)
  assert.equal(invalidCredentialPlan.diagnostics.eligibleModels, 0)
  assert.equal(invalidCredentialPlan.diagnostics.skipped.invalid_credential, 1)
  assert.deepEqual(invalidCredentialPlan.diagnostics.invalidCredentials, [
    { provider: 'openrouter', label: 'OpenRouter', slot: 2 },
  ])
  const invalidMessage = describeEmptyRoutingPlan(invalidCredentialPlan)
  assert.match(invalidMessage, /OpenRouter key slot 2/)
  assert.match(invalidMessage, /invalid/i)
  assert.match(invalidMessage, /API keys/)

  const missingCredentialPlan = buildRoutingPlan({
    credentials: [],
    models: [model({ credentialId: 'mcr_missing' })],
  })
  assert.match(describeEmptyRoutingPlan(missingCredentialPlan), /missing credential/i)

  const disabledPlan = buildRoutingPlan({
    models: [model({ enabled: false })],
  })
  assert.match(describeEmptyRoutingPlan(disabledPlan), /Enable at least one model/)

  const emptyPlan = buildRoutingPlan({ models: [] })
  assert.match(describeEmptyRoutingPlan(emptyPlan), /No enabled model is configured/)

  const tagMismatchPlan = buildRoutingPlan({
    prompt: 'Implement the coding feature and add tests',
    credentials: CREDENTIALS,
    routing: { maxAttempts: 3, fallbackAcrossTags: false, attemptTimeoutSeconds: 1800 },
    models: [model({ tags: ['planning'] })],
  })
  assert.equal(tagMismatchPlan.diagnostics.eligibleModels, 1)
  const tagMessage = describeEmptyRoutingPlan(tagMismatchPlan)
  assert.match(tagMessage, /capability tags/)
  assert.match(tagMessage, /fallback across tags/i)
  assert.match(tagMessage, /coding/)
})

test('buildRoutingPlan skips models marked invalid by validation or catalog reconciliation', () => {
  const plan = buildRoutingPlan({
    prompt: 'Implement the feature and add tests',
    credentials: CREDENTIALS,
    models: [
      model({
        modelId: 'openrouter/retired/model',
        priority: 1,
        credentialId: 'mcr_or_1',
        validationStatus: 'invalid',
      }),
      model({
        modelId: 'openrouter/current/model',
        priority: 2,
        credentialId: 'mcr_or_1',
        validationStatus: 'valid',
      }),
    ],
  })
  assert.deepEqual(
    plan.attempts.map((attempt) => attempt.modelId),
    ['openrouter/current/model'],
  )
  assert.equal(plan.diagnostics.skipped.invalid_model_status, 1)

  const onlyInvalid = buildRoutingPlan({
    credentials: CREDENTIALS,
    models: [
      model({
        modelId: 'openrouter/retired/model',
        credentialId: 'mcr_or_1',
        validationStatus: 'invalid',
      }),
    ],
  })
  assert.equal(onlyInvalid.attempts.length, 0)
  const message = describeEmptyRoutingPlan(onlyInvalid)
  assert.match(message, /marked unavailable/i)
  assert.match(message, /refresh the provider catalog/i)
})

test('model health outcomes set bounded cooldowns and recover on success', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z')
  const failed = applyModelHealthOutcome(
    null,
    {
      provider: 'openrouter',
      modelId: 'openrouter/a',
      slot: 1,
      outcome: 'failed',
      reason: 'rate_limit',
    },
    now,
  )
  assert.equal(failed.failures, 1)
  assert.equal(failed.consecutiveFailures, 1)
  assert.equal(failed.lastOutcome, 'failed')
  assert.equal(failed.lastReason, 'rate_limit')
  assert.equal(failed.cooldownUntil, '2026-01-01T00:15:00.000Z')
  assert.equal(isModelCoolingDown(failed, now), true)
  assert.equal(isModelCoolingDown(failed, now + 15 * 60 * 1000), false)

  const succeeded = applyModelHealthOutcome(
    failed,
    {
      provider: 'openrouter',
      modelId: 'openrouter/a',
      slot: 1,
      outcome: 'succeeded',
      reason: 'completed',
    },
    now + 60 * 1000,
  )
  assert.equal(succeeded.successes, 1)
  assert.equal(succeeded.failures, 1)
  assert.equal(succeeded.consecutiveFailures, 0)
  assert.equal(succeeded.cooldownUntil, null)
  assert.equal(succeeded.lastReason, 'completed')

  const missingKey = applyModelHealthOutcome(
    null,
    {
      provider: 'gemini',
      modelId: 'google/gemini-3.8-flash',
      slot: 2,
      outcome: 'failed',
      reason: 'missing_key',
    },
    now,
  )
  assert.equal(missingKey.cooldownUntil, null)
  assert.equal(missingKey.failures, 1)
  assert.equal(modelHealthKey('gemini', 'google/gemini-3.8-flash', 2), 'gemini|google/gemini-3.8-flash|2')
  assert.equal(cooldownSecondsForReason('transient'), 120)
  assert.equal(cooldownSecondsForReason('agent_error'), 0)
  assert.equal(
    applyModelHealthOutcome(null, {
      provider: 'openrouter',
      modelId: 'openrouter/a',
      slot: 1,
      outcome: 'planned',
    }),
    null,
  )
})

test('buildRoutingPlan demotes cooling models but keeps them as a last resort', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z')
  const models = [
    model({
      modelId: 'openrouter/priority/one',
      displayName: 'Priority One',
      priority: 1,
      tags: ['coding'],
    }),
    model({
      modelId: 'openrouter/priority/two',
      displayName: 'Priority Two',
      priority: 20,
      tags: ['coding'],
    }),
    model({
      modelId: 'openrouter/priority/three',
      displayName: 'Priority Three',
      priority: 30,
      tags: ['coding'],
    }),
  ]
  const health = [
    {
      provider: 'openrouter',
      modelId: 'openrouter/priority/one',
      slot: 1,
      cooldownUntil: new Date(now + 10 * 60 * 1000).toISOString(),
    },
  ]
  const plan = buildRoutingPlan({
    prompt: 'Implement the coding feature',
    credentials: CREDENTIALS,
    routing: { maxAttempts: 2, fallbackAcrossTags: false, attemptTimeoutSeconds: 600 },
    models,
    health,
    now,
  })
  assert.deepEqual(
    plan.attempts.map((attempt) => attempt.modelId),
    ['openrouter/priority/two', 'openrouter/priority/three', 'openrouter/priority/one'],
  )
  // With room for all models the cooling model is still eligible last.
  const fullPlan = buildRoutingPlan({
    prompt: 'Implement the coding feature',
    credentials: CREDENTIALS,
    routing: { maxAttempts: 3, fallbackAcrossTags: false, attemptTimeoutSeconds: 600 },
    models,
    health,
    now,
  })
  assert.deepEqual(
    fullPlan.attempts.map((attempt) => attempt.modelId),
    ['openrouter/priority/two', 'openrouter/priority/three', 'openrouter/priority/one'],
  )
  // An expired cooldown no longer demotes the model.
  const recoveredPlan = buildRoutingPlan({
    prompt: 'Implement the coding feature',
    credentials: CREDENTIALS,
    routing: { maxAttempts: 3, fallbackAcrossTags: false, attemptTimeoutSeconds: 600 },
    models,
    health: [
      {
        ...health[0],
        cooldownUntil: new Date(now - 1).toISOString(),
      },
    ],
    now,
  })
  assert.deepEqual(
    recoveredPlan.attempts.map((attempt) => attempt.modelId),
    ['openrouter/priority/one', 'openrouter/priority/two', 'openrouter/priority/three'],
  )
})
