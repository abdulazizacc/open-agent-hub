// Provider connection checks for the model pool.
//
// Keys are used only for the duration of a check and are never logged,
// stored, or included in the returned message.

import {
  getModelProvider,
  modelIdFormatHint,
  normalizeModelForProvider,
} from './model-providers.mjs'

const DEFAULT_TIMEOUT_MS = 10_000

function resolveEndpoint(url, baseUrl = '') {
  const trimmed = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/, '') : ''
  if (!trimmed) return url
  try {
    const parsed = new URL(url)
    return `${trimmed}${parsed.pathname}${parsed.search}`
  } catch {
    return url
  }
}

export const PROVIDER_TEST_CODES = Object.freeze({
  ok: 'ok',
  invalidKey: 'invalid_key',
  modelUnavailable: 'model_unavailable',
  rateLimited: 'provider_rate_limited',
  unreachable: 'provider_unreachable',
  timeout: 'provider_timeout',
  invalidModel: 'invalid_model',
  providerError: 'provider_error',
})

export function maskApiKey(providerId, apiKey) {
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!trimmed) return '****'
  const provider = getModelProvider(providerId)
  const prefix = provider?.keyPrefixes.find((candidate) => trimmed.startsWith(candidate)) ?? ''
  const tail = trimmed.length >= 8 ? trimmed.slice(-4) : ''
  return `${prefix}****${tail}`
}

function result(fields) {
  return {
    ok: fields.ok === true,
    code: fields.code,
    temporary: fields.temporary === true,
    message: fields.message,
    checkedAt: fields.checkedAt,
    provider: fields.provider,
    model: fields.model,
  }
}

function modelBareId(providerId, model) {
  const slash = model.indexOf('/')
  return slash >= 0 ? model.slice(slash + 1) : model
}

/**
 * Check that a provider API key works and that the provider lists the model.
 * `temporary` marks failures that may succeed later; configuration failures
 * (bad key, unavailable model) are not temporary.
 */
export async function probeProviderModel({
  providerId,
  modelId,
  apiKey,
  baseUrl = '',
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const provider = getModelProvider(providerId)
  const checkedAt = new Date(now()).toISOString()
  if (!provider) {
    return result({
      ok: false,
      code: PROVIDER_TEST_CODES.invalidModel,
      message: 'Unsupported model provider.',
      checkedAt,
    })
  }
  const model = normalizeModelForProvider(provider.id, modelId)
  if (!model) {
    return result({
      ok: false,
      code: PROVIDER_TEST_CODES.invalidModel,
      message: modelIdFormatHint(provider),
      checkedAt,
      provider: provider.id,
    })
  }
  const bare = modelBareId(provider.id, model)
  const base = { provider: provider.id, model }
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    return result({
      ...base,
      ok: false,
      code: PROVIDER_TEST_CODES.invalidKey,
      message: `Enter the ${provider.label} API key to test the connection.`,
      checkedAt,
    })
  }
  if (typeof fetchImpl !== 'function') {
    return result({
      ...base,
      ok: false,
      code: PROVIDER_TEST_CODES.unreachable,
      temporary: true,
      message: `Could not contact ${provider.label} from this server.`,
      checkedAt,
    })
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    if (provider.id === 'opencode') {
      const endpoint = resolveEndpoint(
        provider.modelsEndpoint || 'https://opencode.ai/inference/v1/models',
        baseUrl,
      )
      const response = await fetchImpl(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      })
      if (response.status === 401 || response.status === 403) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.invalidKey,
          message: `${provider.label} rejected the API key. Check the key and try again.`,
          checkedAt,
        })
      }
      if (response.status === 429) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.rateLimited,
          temporary: true,
          message: `${provider.label} is rate limiting requests right now. Try again later.`,
          checkedAt,
        })
      }
      if (!response.ok) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.unreachable,
          temporary: response.status >= 500 || response.status === 408,
          message:
            response.status >= 500
              ? `${provider.label} is temporarily unavailable (HTTP ${response.status}).`
              : `${provider.label} rejected the connection check (HTTP ${response.status}).`,
          checkedAt,
        })
      }
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      const ids = Array.isArray(body?.data)
        ? body.data
            .map((entry) => (entry && typeof entry.id === 'string' ? entry.id : null))
            .filter(Boolean)
        : null
      if (!ids) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.providerError,
          temporary: true,
          message: `${provider.label} returned an unexpected model list. Try again later.`,
          checkedAt,
        })
      }
      if (!ids.includes(bare)) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.modelUnavailable,
          message: `${provider.label} does not list the model '${model}'. Check the model id.`,
          checkedAt,
        })
      }
      return result({
        ...base,
        ok: true,
        code: PROVIDER_TEST_CODES.ok,
        message: `${provider.label} accepted the key and lists ${model}.`,
        checkedAt,
      })
    }

    if (provider.id === 'openrouter') {
      const endpoint = resolveEndpoint(
        provider.modelsEndpoint || 'https://openrouter.ai/api/v1/models',
        baseUrl,
      )
      const response = await fetchImpl(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      })
      if (response.status === 401 || response.status === 403) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.invalidKey,
          message: `${provider.label} rejected the API key. Check the key and try again.`,
          checkedAt,
        })
      }
      if (response.status === 429) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.rateLimited,
          temporary: true,
          message: `${provider.label} is rate limiting requests right now. Try again later.`,
          checkedAt,
        })
      }
      if (!response.ok) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.unreachable,
          temporary: response.status >= 500 || response.status === 408,
          message:
            response.status >= 500
              ? `${provider.label} is temporarily unavailable (HTTP ${response.status}).`
              : `${provider.label} rejected the connection check (HTTP ${response.status}).`,
          checkedAt,
        })
      }
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      const ids = Array.isArray(body?.data)
        ? body.data
            .map((entry) => (entry && typeof entry.id === 'string' ? entry.id : null))
            .filter(Boolean)
        : null
      if (!ids) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.providerError,
          temporary: true,
          message: `${provider.label} returned an unexpected model list. Try again later.`,
          checkedAt,
        })
      }
      if (!ids.includes(bare)) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.modelUnavailable,
          message: `${provider.label} does not list the model '${model}'. Check the model id.`,
          checkedAt,
        })
      }
      return result({
        ...base,
        ok: true,
        code: PROVIDER_TEST_CODES.ok,
        message: `${provider.label} accepted the key and lists ${model}.`,
        checkedAt,
      })
    }

    if (provider.id === 'nvidia') {
      const endpoint = resolveEndpoint(
        provider.modelsEndpoint || 'https://integrate.api.nvidia.com/v1/models',
        baseUrl,
      )
      const response = await fetchImpl(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      })
      if (response.status === 401 || response.status === 403) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.invalidKey,
          message: `${provider.label} rejected the API key. Check the key and try again.`,
          checkedAt,
        })
      }
      if (response.status === 429) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.rateLimited,
          temporary: true,
          message: `${provider.label} is rate limiting requests right now. Try again later.`,
          checkedAt,
        })
      }
      if (!response.ok) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.unreachable,
          temporary: response.status >= 500 || response.status === 408,
          message:
            response.status >= 500
              ? `${provider.label} is temporarily unavailable (HTTP ${response.status}).`
              : `${provider.label} rejected the connection check (HTTP ${response.status}).`,
          checkedAt,
        })
      }
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      const ids = Array.isArray(body?.data)
        ? body.data
            .map((entry) => (entry && typeof entry.id === 'string' ? entry.id : null))
            .filter(Boolean)
        : null
      if (!ids) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.providerError,
          temporary: true,
          message: `${provider.label} returned an unexpected model list. Try again later.`,
          checkedAt,
        })
      }
      if (!ids.includes(bare)) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.modelUnavailable,
          message: `${provider.label} does not list the model '${model}'. Check the model id.`,
          checkedAt,
        })
      }
      return result({
        ...base,
        ok: true,
        code: PROVIDER_TEST_CODES.ok,
        message: `${provider.label} accepted the key and lists ${model}.`,
        checkedAt,
      })
    }

    // Google Gemini
    const response = await fetchImpl(
      resolveEndpoint(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(bare)}`,
        baseUrl,
      ),
      {
        method: 'GET',
        headers: {
          'x-goog-api-key': apiKey.trim(),
          Accept: 'application/json',
        },
        signal: controller.signal,
      },
    )
    if (response.status === 401 || response.status === 403) {
      return result({
        ...base,
        ok: false,
        code: PROVIDER_TEST_CODES.invalidKey,
        message: `${provider.label} rejected the API key. Check the key and try again.`,
        checkedAt,
      })
    }
    if (response.status === 429) {
      return result({
        ...base,
        ok: false,
        code: PROVIDER_TEST_CODES.rateLimited,
        temporary: true,
        message: `${provider.label} is rate limiting requests right now. Try again later.`,
        checkedAt,
      })
    }
    if (response.status === 404) {
      return result({
        ...base,
        ok: false,
        code: PROVIDER_TEST_CODES.modelUnavailable,
        message: `${provider.label} does not list the model '${model}'. Check the model id.`,
        checkedAt,
      })
    }
    if (response.status === 400) {
      let text = ''
      try {
        text = await response.text()
      } catch {
        text = ''
      }
      if (/api key|permission|unauthori[sz]ed|invalid key/i.test(text)) {
        return result({
          ...base,
          ok: false,
          code: PROVIDER_TEST_CODES.invalidKey,
          message: `${provider.label} rejected the API key. Check the key and try again.`,
          checkedAt,
        })
      }
      return result({
        ...base,
        ok: false,
        code: PROVIDER_TEST_CODES.modelUnavailable,
        message: `${provider.label} rejected the model '${model}'. Check the model id.`,
        checkedAt,
      })
    }
    if (!response.ok) {
      return result({
        ...base,
        ok: false,
        code: PROVIDER_TEST_CODES.unreachable,
        temporary: response.status >= 500 || response.status === 408,
        message:
          response.status >= 500
            ? `${provider.label} is temporarily unavailable (HTTP ${response.status}).`
            : `${provider.label} rejected the connection check (HTTP ${response.status}).`,
        checkedAt,
      })
    }
    return result({
      ...base,
      ok: true,
      code: PROVIDER_TEST_CODES.ok,
      message: `${provider.label} accepted the key and lists ${model}.`,
      checkedAt,
    })
  } catch (error) {
    const aborted = error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')
    return result({
      ...base,
      ok: false,
      code: aborted ? PROVIDER_TEST_CODES.timeout : PROVIDER_TEST_CODES.unreachable,
      temporary: true,
      message: aborted
        ? `Timed out contacting ${provider.label}. Try again later.`
        : `Could not reach ${provider.label}. This may be temporary; try again.`,
      checkedAt,
    })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Dynamically fetch the live list of models from a provider's catalog API.
 * Uses the supplied API key only for this request; never logs or stores it.
 */
export async function discoverProviderModels({
  providerId,
  apiKey = '',
  baseUrl = '',
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const provider = getModelProvider(providerId)
  const fetchedAt = new Date(now()).toISOString()
  if (!provider) {
    return {
      ok: false,
      code: PROVIDER_TEST_CODES.invalidModel,
      message: 'Unsupported model provider.',
      models: [],
      fetchedAt,
    }
  }
  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!trimmedKey && !provider.supportsPublicCatalog) {
    return {
      ok: false,
      code: PROVIDER_TEST_CODES.invalidKey,
      message: `Enter a ${provider.label} API key to fetch its live model list.`,
      provider: provider.id,
      models: [],
      fetchedAt,
    }
  }
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      code: PROVIDER_TEST_CODES.unreachable,
      message: `Could not contact ${provider.label} from this server.`,
      provider: provider.id,
      models: [],
      fetchedAt,
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const isGemini = provider.id === 'gemini'
    const assumesFreeTier = Boolean(provider.assumesFreeTier)
    const url = resolveEndpoint(provider.modelsEndpoint, baseUrl)
    const headers = { Accept: 'application/json' }
    if (trimmedKey) {
      if (isGemini) headers['x-goog-api-key'] = trimmedKey
      else headers.Authorization = `Bearer ${trimmedKey}`
    }
    const response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    })
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        code: PROVIDER_TEST_CODES.invalidKey,
        message: `${provider.label} rejected the API key.`,
        provider: provider.id,
        models: [],
        fetchedAt,
      }
    }
    if (response.status === 429) {
      return {
        ok: false,
        code: PROVIDER_TEST_CODES.rateLimited,
        message: `${provider.label} is rate limiting requests right now.`,
        provider: provider.id,
        models: [],
        fetchedAt,
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        code: PROVIDER_TEST_CODES.unreachable,
        message: `${provider.label} returned HTTP ${response.status} when listing models.`,
        provider: provider.id,
        models: [],
        fetchedAt,
      }
    }
    const body = await response.json()
    let entries = []
    if (isGemini && Array.isArray(body?.models)) {
      entries = body.models
        .filter((entry) => entry && typeof entry.name === 'string')
        .map((entry) => {
          const bare = entry.name.replace(/^models\//, '')
          const modelId = `google/${bare}`
          return {
            modelId,
            label: typeof entry.displayName === 'string' && entry.displayName ? entry.displayName : bare,
            // Gemini's catalog does not publish per-model pricing; the provider
            // offers a free tier, so all catalog models are free-tier eligible.
            isFree: assumesFreeTier,
          }
        })
    } else if (Array.isArray(body?.data)) {
      entries = body.data
        .filter((entry) => entry && typeof entry.id === 'string')
        .map((entry) => {
          const bare = entry.id
          const modelId = `${provider.id}/${bare}`
          const isFree =
            assumesFreeTier ||
            /:free$/i.test(bare) ||
            /-free$/i.test(bare) ||
            (entry.pricing &&
              entry.pricing.prompt !== null && entry.pricing.prompt !== undefined &&
              entry.pricing.completion !== null && entry.pricing.completion !== undefined &&
              String(entry.pricing.prompt).trim() !== '' &&
              String(entry.pricing.completion).trim() !== '' &&
              Number(entry.pricing.prompt) === 0 &&
              Number(entry.pricing.completion) === 0)
          return {
            modelId,
            label: typeof entry.name === 'string' && entry.name ? entry.name : bare,
            isFree: Boolean(isFree),
          }
        })
    }
    entries.sort((a, b) => {
      if (a.isFree !== b.isFree) return a.isFree ? -1 : 1
      return a.modelId.localeCompare(b.modelId)
    })
    return {
      ok: true,
      code: PROVIDER_TEST_CODES.ok,
      message: `Loaded ${entries.length} model${entries.length === 1 ? '' : 's'} from ${provider.label}.`,
      provider: provider.id,
      models: entries,
      fetchedAt,
    }
  } catch (error) {
    const aborted = error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')
    return {
      ok: false,
      code: aborted ? PROVIDER_TEST_CODES.timeout : PROVIDER_TEST_CODES.unreachable,
      message: aborted
        ? `Timed out contacting ${provider.label}.`
        : `Could not reach ${provider.label}.`,
      provider: provider.id,
      models: [],
      fetchedAt,
    }
  } finally {
    clearTimeout(timer)
  }
}
