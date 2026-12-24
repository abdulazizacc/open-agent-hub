// Model pool domain logic shared by the Node server and Cloudflare Worker.
//
// Credentials are metadata only: the raw API key is written to GitHub Actions
// secrets (write-only) and never stored in the hub database or returned. The
// hub keeps a masked hint and validation status for display.

import { GitHubProviderError } from './github-provider.mjs'
import {
  getModelProvider,
  isValidCredentialSlot,
  MAX_CREDENTIAL_SLOTS,
  MIN_CREDENTIAL_SLOT,
  normalizeModelForProvider,
  secretNameForSlot,
} from './model-providers.mjs'
import { MODEL_TAGS, normalizeRouting } from './model-router.mjs'
import { discoverProviderModels, maskApiKey, probeProviderModel } from './model-validation.mjs'
import { parseRepositoryCoordinates, resolveRunnerConfig } from './repository-policy.mjs'

const PUBLIC_ERROR_MESSAGES = {
  github_secrets_permission_denied:
    'The GitHub App cannot manage Actions secrets. On GitHub, grant the app Secrets read and write permission and approve the installation, then try again.',
  installation_unavailable:
    'The GitHub App installation is no longer available. Reconnect GitHub and try again.',
  invalid_secret_value: 'The model API key is not valid.',
}

export function makeModelPoolId(prefix) {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}_${uuid.slice(0, 12)}`
}

function projectBase(project) {
  return {
    projectId: project.id,
    projectName: project.name,
    repositoryUrl: project.repositoryUrl,
  }
}

function projectError(error, logger) {
  const code = error instanceof GitHubProviderError ? error.code : 'github_unavailable'
  try {
    logger.error('[open-agent-hub] model pool request failed', code)
  } catch {
    // Logging must never expose credentials or crash the request.
  }
  if (error instanceof GitHubProviderError && PUBLIC_ERROR_MESSAGES[code]) {
    return { code, message: PUBLIC_ERROR_MESSAGES[code] }
  }
  return {
    code: 'github_unavailable',
    message: 'GitHub could not complete the request. Try again.',
  }
}

function invalidRepositoryError() {
  return {
    code: 'invalid_repository_url',
    message: 'This project does not have a valid GitHub repository URL.',
  }
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return []
  const result = []
  for (const tag of tags) {
    if (typeof tag !== 'string') continue
    const value = tag.trim().toLowerCase()
    if (!MODEL_TAGS.includes(value) || result.includes(value)) continue
    result.push(value)
  }
  return result
}

export function publicModelCredential(credential) {
  if (!credential) return null
  return {
    id: credential.id,
    provider: credential.provider,
    label: credential.label,
    slot: credential.slot,
    secretName: credential.secretName ?? secretNameForSlot(credential.provider, credential.slot),
    keyHint: credential.keyHint ?? '****',
    validationStatus: credential.validationStatus ?? 'unknown',
    ...(credential.validationMessage ? { validationMessage: credential.validationMessage } : {}),
    ...(credential.validatedAt ? { validatedAt: credential.validatedAt } : {}),
    createdAt: credential.createdAt,
    updatedAt: credential.updatedAt,
  }
}

export function publicAgentModel(model) {
  if (!model) return null
  return {
    id: model.id,
    provider: model.provider,
    modelId: model.modelId,
    displayName: model.displayName,
    credentialId: model.credentialId,
    enabled: Boolean(model.enabled),
    priority: model.priority,
    tags: normalizeTags(model.tags),
    validationStatus: model.validationStatus ?? 'unknown',
    ...(model.validationMessage ? { validationMessage: model.validationMessage } : {}),
    ...(model.validatedAt ? { validatedAt: model.validatedAt } : {}),
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
  }
}

export function publicAgentRouting(routing) {
  const normalized = normalizeRouting(routing)
  return {
    ...normalized,
    ...(routing?.updatedAt ? { updatedAt: routing.updatedAt } : {}),
  }
}

/**
 * Resolve the credential slot for a save. Without a requested slot, the first
 * free slot 1..3 is used; if all are used the caller must choose a slot to rotate.
 */
export function planCredentialSlot({ providerId, requestedSlot, credentials = [] }) {
  const provider = getModelProvider(providerId)
  if (!provider) {
    return { error: { code: 'unsupported_provider', message: 'Unsupported model provider.' } }
  }
  const existingForProvider = credentials.filter(
    (credential) => credential.provider === provider.id,
  )
  if (requestedSlot !== undefined && requestedSlot !== null) {
    if (!isValidCredentialSlot(requestedSlot)) {
      return {
        error: {
          code: 'validation_failed',
          message: `Credential slot must be between ${MIN_CREDENTIAL_SLOT} and ${MAX_CREDENTIAL_SLOTS}.`,
        },
      }
    }
    return {
      slot: requestedSlot,
      existing:
        existingForProvider.find((credential) => credential.slot === requestedSlot) ?? null,
    }
  }
  for (let slot = MIN_CREDENTIAL_SLOT; slot <= MAX_CREDENTIAL_SLOTS; slot += 1) {
    const existing = existingForProvider.find((credential) => credential.slot === slot)
    if (!existing) return { slot, existing: null }
  }
  return {
    error: {
      code: 'credential_slots_full',
      message: `All ${MAX_CREDENTIAL_SLOTS} credential slots for ${provider.label} are used. Choose a slot to rotate an existing key.`,
    },
  }
}

export function buildCredentialRecord({
  existing = null,
  providerId,
  slot,
  label,
  apiKey,
  now,
}) {
  const provider = getModelProvider(providerId)
  if (!provider) throw new Error('Unsupported model provider.')
  const timestamp = new Date(now()).toISOString()
  return {
    id: existing?.id ?? makeModelPoolId('mcr'),
    provider: provider.id,
    slot,
    label: label?.trim() || existing?.label || `${provider.label} key ${slot}`,
    keyHint: maskApiKey(provider.id, apiKey),
    secretName: secretNameForSlot(provider.id, slot),
    validationStatus: 'unknown',
    validationMessage: null,
    validatedAt: null,
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp,
  }
}

// Catalogs rarely publish task capabilities. Use conservative name hints and
// leave all other models general so they remain eligible for every task.
export function inferredModelTags(model) {
  const name = `${model.modelId} ${model.label}`.toLowerCase()
  const tags = []
  if (/coder|coding|code|devstral/.test(name)) tags.push('coding')
  if (/reason|think|deepseek-r1/.test(name)) tags.push('planning', 'review')
  if (/flash|instant|lightning|mini/.test(name)) tags.push('fast')
  return tags.length ? tags : ['general']
}

export function freeCatalogModels({ providerId, discovered, existingModels = [] }) {
  if (!discovered?.ok || !Array.isArray(discovered.models)) return []
  const provider = getModelProvider(providerId)
  if (!provider) return []
  const existing = new Set(existingModels.map((model) => model.modelId))
  const seen = new Set()
  return discovered.models.filter((model) => {
    if (!model?.isFree || existing.has(model.modelId) || seen.has(model.modelId)) return false
    if (!normalizeModelForProvider(providerId, model.modelId)) return false
    // Catalogs without prices only advertise free-tier access. Limit those
    // providers to the explicit free-tier list already exposed by the hub.
    if (['gemini', 'nvidia', 'groq'].includes(providerId) && !provider.freeModels.includes(model.modelId)) return false
    seen.add(model.modelId)
    return true
  }).slice(0, 40)
}

export async function saveCredentialSecretToProjects({
  githubProvider,
  projects = [],
  runnerRepository,
  providerId,
  slot,
  apiKey,
  logger,
}) {
  const provider = getModelProvider(providerId)
  if (!provider) throw new Error('Unsupported model provider.')
  const secretName = secretNameForSlot(provider, slot)
  const runner = parseRepositoryCoordinates(resolveRunnerConfig({ repository: runnerRepository }).repository)
  const results = []
  let saved = false
  let saveError = null
  try {
    await githubProvider.setActionsSecret({ owner: runner.owner, repo: runner.repo, secretName, value: apiKey })
    saved = true
  } catch (error) {
    saveError = projectError(error, logger)
  }
  for (const project of projects) {
    const base = projectBase(project)
    const parsed = parseRepositoryUrlSafe(project.repositoryUrl)
    if (!parsed) {
      results.push({
        ...base,
        provider: provider.id,
        secretName,
        keySaved: false,
        ok: false,
        error: invalidRepositoryError(),
      })
      continue
    }
    results.push({ ...base, provider: provider.id, secretName, keySaved: saved, ok: saved,
      ...(saveError ? { error: saveError } : {}) })
  }
  if (results.length === 0) results.push({ provider: provider.id, secretName, keySaved: saved, ok: saved,
    ...(saveError ? { error: saveError } : {}) })
  return results
}

function parseRepositoryUrlSafe(value) {
  if (typeof value !== 'string') return null
  const match = value.trim().match(/^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i)
  if (!match) return null
  return { owner: match[1], repo: match[2] }
}

export function buildModelRecord({ input, credential, existing = null, now }) {
  const provider = getModelProvider(input.provider)
  if (!provider) {
    return { error: { code: 'unsupported_provider', message: 'Unsupported model provider.' } }
  }
  const modelId = normalizeModelForProvider(provider.id, input.modelId)
  if (!modelId) {
    return {
      error: {
        code: 'invalid_model',
        message: `Use a ${provider.label} model id such as ${provider.defaultModel}.`,
      },
    }
  }
  if (!credential) {
    return {
      error: {
        code: 'credential_not_found',
        field: 'credentialId',
        message: 'Choose a saved provider credential.',
      },
    }
  }
  if (credential.provider !== provider.id) {
    return {
      error: {
        code: 'credential_provider_mismatch',
        field: 'credentialId',
        message: 'The selected credential belongs to a different provider.',
      },
    }
  }
  if (existing) {
    return {
      error: {
        code: 'model_exists',
        message: 'That model is already configured for this provider.',
      },
    }
  }
  const timestamp = new Date(now()).toISOString()
  const displayName =
    typeof input.displayName === 'string' && input.displayName.trim()
      ? input.displayName.trim()
      : modelId
  return {
    model: {
      id: makeModelPoolId('mdl'),
      provider: provider.id,
      modelId,
      displayName,
      credentialId: credential.id,
      enabled: input.enabled === undefined ? true : Boolean(input.enabled),
      priority:
        Number.isInteger(input.priority) ? Math.min(9999, Math.max(0, input.priority)) : 100,
      tags: normalizeTags(input.tags),
      validationStatus: 'unknown',
      validationMessage: null,
      validatedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  }
}

export function applyModelPatch({ model, patch, now }) {
  const timestamp = new Date(now()).toISOString()
  const next = {
    ...model,
    updatedAt: timestamp,
  }
  if (patch.displayName !== undefined) {
    next.displayName = patch.displayName.trim() || model.modelId
  }
  if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled)
  if (patch.priority !== undefined) next.priority = patch.priority
  if (patch.tags !== undefined) next.tags = normalizeTags(patch.tags)
  return next
}

export function mergeAgentRouting(current, input) {
  const merged = {
    ...normalizeRouting(current),
    ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
    ...(input.fallbackAcrossTags !== undefined
      ? { fallbackAcrossTags: input.fallbackAcrossTags }
      : {}),
    ...(input.attemptTimeoutSeconds !== undefined
      ? { attemptTimeoutSeconds: input.attemptTimeoutSeconds }
      : {}),
  }
  return normalizeRouting(merged)
}

export async function buildModelPoolStatus({
  githubProvider,
  projects = [],
  runnerRepository,
  credentials = [],
  models = [],
  routing = null,
  health = [],
  logger = console,
}) {
  const runner = parseRepositoryCoordinates(resolveRunnerConfig({ repository: runnerRepository }).repository)
  const projectStatuses = []
  for (const project of projects) {
    const base = projectBase(project)
    const parsed = parseRepositoryUrlSafe(project.repositoryUrl)
    if (!parsed) {
      projectStatuses.push({
        ...base,
        credentials: [],
        error: invalidRepositoryError(),
      })
      continue
    }
    const credentialStatuses = []
    for (const credential of credentials) {
      const secretName =
        credential.secretName ?? secretNameForSlot(credential.provider, credential.slot)
      try {
        const status = await githubProvider.getActionsSecret({
          owner: runner.owner,
          repo: runner.repo,
          secretName,
        })
        credentialStatuses.push({
          credentialId: credential.id,
          provider: credential.provider,
          secretName,
          configured: Boolean(status?.configured),
          ...(status?.updatedAt ? { updatedAt: status.updatedAt } : {}),
        })
      } catch (error) {
        credentialStatuses.push({
          credentialId: credential.id,
          provider: credential.provider,
          secretName,
          configured: false,
          error: projectError(error, logger),
        })
      }
    }
    projectStatuses.push({
      ...base,
      credentials: credentialStatuses,
    })
  }
  return {
    credentials: credentials.map(publicModelCredential),
    models: models.map(publicAgentModel),
    routing: publicAgentRouting(routing),
    health: Array.isArray(health) ? health : [],
    projects: projectStatuses,
  }
}

export async function runModelConnectionCheck({
  providerId,
  modelId,
  apiKey,
  fetchImpl,
  now,
}) {
  return probeProviderModel({ providerId, modelId, apiKey, fetchImpl, now })
}

export async function runModelDiscovery({
  providerId,
  apiKey,
  fetchImpl,
  now,
}) {
  return discoverProviderModels({ providerId, apiKey, fetchImpl, now })
}

export { parseRepositoryUrlSafe as parseRepositoryUrlForPool }
