// Provider registry for the model pool and execution engine.
//
// The hub never stores raw model API keys. Saving a provider key writes it to
// the matching GitHub Actions secret (write-only); the model pool keeps only
// metadata and masked hints, and dispatches non-secret routing plans.

export const MODEL_CONFIG_SECRET_NAME = 'OPEN_AGENT_HUB_MODEL_CONFIG'
export const MAX_CREDENTIAL_SLOTS = 3
export const MIN_CREDENTIAL_SLOT = 1

const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,219}$/

const PROVIDER_DEFINITIONS = [
  {
    id: 'opencode',
    label: 'OpenCode',
    secretName: 'OPEN_AGENT_HUB_OPENCODE_API_KEY',
    modelPrefixes: ['opencode'],
    // Free-tier models verified with zero cost in the OpenCode catalog
    // (https://models.dev) and listed by https://opencode.ai/inference/v1/models.
    // Free OpenCode models use the opencode/<model-id> format in the OpenCode
    // CLI. Users can still enter any other valid model id manually.
    freeModels: [
      'opencode/deepseek-v4.1-flash-free',
      'opencode/nemotron-3.5-lightning-free',
      'opencode/mimo-v2.6-flash-free',
      'opencode/flint-v1.1-free',
      'opencode/hy4-flash-free',
      'opencode/muse-ember-1.1-free',
      'opencode/iceman-free',
      'opencode/nemotron-3.5-super-vl-free',
    ],
    envNames: ['OPENCODE_API_KEY'],
    keyHint: 'oc_sk_...',
    keyPrefixes: ['oc_sk_', 'oc_sk-'],
    modelsEndpoint: 'https://opencode.ai/inference/v1/models',
    supportsPublicCatalog: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    secretName: 'OPEN_AGENT_HUB_OPENROUTER_API_KEY',
    modelPrefixes: ['openrouter'],
    // Curated zero-price chat/tool models verified against
    // https://openrouter.ai/api/v1/models (pricing.prompt = 0 and
    // pricing.completion = 0, tools supported) and models.dev (not deprecated).
    // Users can still enter any valid OpenRouter model id manually when they
    // want a different model.
    freeModels: [
      'openrouter/nvidia/nemotron-3.5-lightning:free',
      'openrouter/google/gemma-4-31b-it:free',
      'openrouter/prime-intellect/intellect-4:free',
      'openrouter/recursive/flint-v1.1:free',
    ],
    envNames: ['OPENROUTER_API_KEY'],
    keyHint: 'sk-or-v1-...',
    keyPrefixes: ['sk-or-'],
    modelsEndpoint: 'https://openrouter.ai/api/v1/models',
    supportsPublicCatalog: true,
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    secretName: 'OPEN_AGENT_HUB_GEMINI_API_KEY',
    modelPrefixes: ['google', 'gemini'],
    // Gemini Flash has a free tier with rate limits in Google AI Studio.
    freeModels: ['google/gemini-3.8-flash'],
    envNames: ['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'GOOGLE_API_KEY'],
    keyHint: 'AIza...',
    keyPrefixes: ['AIza'],
    modelsEndpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
    supportsPublicCatalog: false,
  },
  {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    secretName: 'OPEN_AGENT_HUB_NVIDIA_API_KEY',
    modelPrefixes: ['nvidia'],
    // NVIDIA NIM offers free-tier API credits via build.nvidia.com using an
    // OpenAI-compatible endpoint. Users can fetch live models or enter any
    // nvidia/<org>/<model> id manually.
    freeModels: [
      'nvidia/meta/llama-3.3-70b-instruct',
      'nvidia/deepseek-ai/deepseek-r1',
      'nvidia/qwen/qwen2.5-coder-32b-instruct',
      'nvidia/nvidia/llama-3.1-nemotron-70b-instruct',
    ],
    envNames: ['NVIDIA_API_KEY', 'NVIDIA_NIM_API_KEY'],
    keyHint: 'nvapi-...',
    keyPrefixes: ['nvapi-'],
    modelsEndpoint: 'https://integrate.api.nvidia.com/v1/models',
    supportsPublicCatalog: false,
  },
  {
    id: 'groq',
    label: 'Groq',
    secretName: 'OPEN_AGENT_HUB_GROQ_API_KEY',
    modelPrefixes: ['groq'],
    // Groq offers fast inference with a free tier via console.groq.com.
    // Users can fetch live models or enter any groq/<model-id> manually.
    freeModels: [
      'groq/llama-3.3-70b-versatile',
      'groq/llama-3.1-8b-instant',
      'groq/deepseek-r1-distill-llama-70b',
      'groq/qwen-qwq-32b',
    ],
    envNames: ['GROQ_API_KEY'],
    keyHint: 'gsk_...',
    keyPrefixes: ['gsk_'],
    modelsEndpoint: 'https://api.groq.com/openai/v1/models',
    supportsPublicCatalog: false,
  },
]

export const MODEL_PROVIDERS = Object.freeze(
  PROVIDER_DEFINITIONS.map((provider) =>
    Object.freeze({
      ...provider,
      defaultModel: provider.freeModels[0],
      modelPrefixes: Object.freeze([...provider.modelPrefixes]),
      freeModels: Object.freeze([...provider.freeModels]),
      envNames: Object.freeze([...provider.envNames]),
      keyPrefixes: Object.freeze([...provider.keyPrefixes]),
    }),
  ),
)

function findProvider(id) {
  return MODEL_PROVIDERS.find((provider) => provider.id === id) ?? null
}

export function publicModelProvider(provider) {
  return {
    id: provider.id,
    label: provider.label,
    secretName: provider.secretName,
    defaultModel: provider.defaultModel,
    freeModels: [...provider.freeModels],
    envNames: [...provider.envNames],
    keyHint: provider.keyHint,
    maxCredentials: MAX_CREDENTIAL_SLOTS,
    supportsPublicCatalog: Boolean(provider.supportsPublicCatalog),
  }
}

/**
 * GitHub Actions secret name for a provider credential slot. Slot 1 keeps the
 * original secret name for compatibility; extra slots add a numeric suffix.
 */
export function secretNameForSlot(providerOrId, slot) {
  const provider =
    typeof providerOrId === 'string' ? getModelProvider(providerOrId) : providerOrId
  if (!provider) return null
  if (!Number.isInteger(slot) || slot < MIN_CREDENTIAL_SLOT || slot > MAX_CREDENTIAL_SLOTS) {
    return null
  }
  return slot === 1 ? provider.secretName : `${provider.secretName}_${slot}`
}

export function isValidCredentialSlot(slot) {
  return (
    Number.isInteger(slot) &&
    slot >= MIN_CREDENTIAL_SLOT &&
    slot <= MAX_CREDENTIAL_SLOTS
  )
}

export function listModelProviders() {
  return MODEL_PROVIDERS.map(publicModelProvider)
}

export function getModelProvider(id) {
  return typeof id === 'string' ? findProvider(id.trim().toLowerCase()) : null
}

export function getModelProviderByModel(model) {
  if (typeof model !== 'string') return null
  const trimmed = model.trim()
  if (!trimmed) return null
  const slash = trimmed.indexOf('/')
  if (slash <= 0) return null
  const prefix = trimmed.slice(0, slash)
  return (
    MODEL_PROVIDERS.find((provider) => provider.modelPrefixes.includes(prefix)) ?? null
  )
}

export function inferProviderFromKey(apiKey) {
  if (typeof apiKey !== 'string') return null
  const trimmed = apiKey.trim()
  if (!trimmed) return null
  return (
    MODEL_PROVIDERS.find((provider) =>
      provider.keyPrefixes.some((prefix) => trimmed.startsWith(prefix)),
    ) ?? null
  )
}

export function findOtherProviderForPrefix(apiKey, selectedProvider) {
  if (typeof apiKey !== 'string') return null
  const trimmed = apiKey.trim()
  if (!trimmed) return null
  return (
    MODEL_PROVIDERS.find(
      (provider) =>
        provider.id !== selectedProvider.id &&
        provider.keyPrefixes.some((prefix) => trimmed.startsWith(prefix)),
    ) ?? null
  )
}

export function isValidModelForProvider(providerId, value) {
  if (typeof value !== 'string') return false
  const provider = getModelProvider(providerId)
  if (!provider) return false
  return normalizeModelForProvider(provider.id, value) === value.trim()
}

export function normalizeModelForProvider(providerId, value) {
  const provider = getModelProvider(providerId)
  if (!provider) return null
  if (value === undefined || value === null) return provider.defaultModel
  if (typeof value !== 'string') return null
  let model = value.trim()
  if (!model) return provider.defaultModel
  if (provider.id === 'gemini' && model.startsWith('gemini/')) {
    model = `google/${model.slice('gemini/'.length)}`
  }
  const slash = model.indexOf('/')
  if (slash <= 0) return null
  const prefix = model.slice(0, slash)
  const rest = model.slice(slash + 1)
  if (!provider.modelPrefixes.includes(prefix) || !rest) return null
  if (!MODEL_PATTERN.test(model)) return null
  return model
}

export function validateModelBodyFields(body) {
  const errors = {}
  if (!Object.prototype.hasOwnProperty.call(body, 'provider')) {
    errors.provider = 'Choose a provider.'
  } else if (typeof body.provider !== 'string' || !body.provider.trim()) {
    errors.provider = 'Choose a provider.'
  } else if (!getModelProvider(body.provider)) {
    errors.provider = `Unsupported provider. Use one of: ${MODEL_PROVIDERS.map((provider) => provider.id).join(', ')}.`
  }
  return errors
}
