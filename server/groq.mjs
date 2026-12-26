// Shared Groq helper service used by the Node server and Cloudflare Worker.
//
// The browser never calls Groq and never receives HUB_GROQ_API_KEY. Authenticated
// hub routes use this module for prompt enhancement and short voice dictation.
// Audio is forwarded once to Groq and is never stored or logged.

export const GROQ_DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1'
export const GROQ_DEFAULT_TEXT_MODEL = 'openai/gpt-oss-20b'
export const GROQ_DEFAULT_TRANSCRIBE_MODEL = 'whisper-large-v3-turbo'
export const MAX_IMPROVE_INPUT_CHARS = 4000
export const MAX_IMPROVE_OUTPUT_CHARS = 4000
export const GROQ_MAX_COMPLETION_TOKENS = 1600
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024
export const MAX_IMPROVE_BODY_BYTES = 24 * 1024
export const MAX_TRANSCRIBE_BODY_BYTES = 3 * 1024 * 1024
export const GROQ_IMPROVE_TIMEOUT_MS = 15_000
export const GROQ_TRANSCRIBE_TIMEOUT_MS = 30_000

const IMPROVE_INSTRUCTION = [
  'Rewrite the user request below into a clearer, more actionable prompt for an AI coding agent.',
  'Fix grammar, clarity, structure, and ambiguity.',
  'Make implicit goals, constraints, and acceptance criteria explicit only when they follow from the request; do not invent new scope, features, requirements, technologies, or unrelated details.',
  'Preserve every specific detail from the original, including file paths, commands, error messages, versions, and names.',
  'Keep short requests concise; for multi-part requests, use brief structure such as Goal, Requirements, Constraints, and Verification when it helps.',
  'Return only the rewritten prompt with no preamble, quotes, or explanation.',
].join(' ')

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

const AUDIO_FORMATS = new Map([
  ['audio/webm', { extension: 'webm', contentType: 'audio/webm' }],
  ['audio/ogg', { extension: 'ogg', contentType: 'audio/ogg' }],
  ['audio/mp4', { extension: 'mp4', contentType: 'audio/mp4' }],
  ['audio/m4a', { extension: 'm4a', contentType: 'audio/mp4' }],
  ['audio/x-m4a', { extension: 'm4a', contentType: 'audio/mp4' }],
  ['audio/wav', { extension: 'wav', contentType: 'audio/wav' }],
  ['audio/x-wav', { extension: 'wav', contentType: 'audio/wav' }],
  ['audio/wave', { extension: 'wav', contentType: 'audio/wav' }],
  ['audio/mpeg', { extension: 'mp3', contentType: 'audio/mpeg' }],
  ['audio/mp3', { extension: 'mp3', contentType: 'audio/mpeg' }],
  ['audio/flac', { extension: 'flac', contentType: 'audio/flac' }],
  ['audio/x-flac', { extension: 'flac', contentType: 'audio/flac' }],
  ['audio/mpga', { extension: 'mpga', contentType: 'audio/mpeg' }],
])

export class GroqServiceError extends Error {
  constructor(status, code, message, { fields, headers } = {}) {
    super(message)
    this.name = 'GroqServiceError'
    this.status = status
    this.code = code
    this.fields = fields
    this.headers = headers
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatLimit(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function trimmedString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function positiveInteger(value, fallback) {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : fallback
}

function optionOrEnv(options, optionKey, envKey, env) {
  if (options[optionKey] !== undefined) return options[optionKey]
  return env?.[envKey]
}

export function resolveGroqConfig(options = {}, env = {}) {
  const apiKey = trimmedString(
    optionOrEnv(options, 'apiKey', 'HUB_GROQ_API_KEY', env),
  )
  const baseUrl = (
    trimmedString(optionOrEnv(options, 'baseUrl', 'HUB_GROQ_API_BASE_URL', env)) ??
    GROQ_DEFAULT_BASE_URL
  ).replace(/\/+$/, '')
  const textModel =
    trimmedString(optionOrEnv(options, 'textModel', 'HUB_GROQ_TEXT_MODEL', env)) ??
    GROQ_DEFAULT_TEXT_MODEL
  const transcribeModel =
    trimmedString(
      optionOrEnv(options, 'transcribeModel', 'HUB_GROQ_TRANSCRIBE_MODEL', env),
    ) ?? GROQ_DEFAULT_TRANSCRIBE_MODEL
  const fetchImpl =
    options.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null)
  return {
    apiKey,
    baseUrl,
    textModel,
    transcribeModel,
    fetchImpl,
    improveTimeoutMs: positiveInteger(
      options.improveTimeoutMs,
      GROQ_IMPROVE_TIMEOUT_MS,
    ),
    transcribeTimeoutMs: positiveInteger(
      options.transcribeTimeoutMs,
      GROQ_TRANSCRIBE_TIMEOUT_MS,
    ),
  }
}

function requireGroqKey(config) {
  if (!config.apiKey) {
    throw new GroqServiceError(
      503,
      'groq_not_configured',
      'Groq is not configured on this server.',
    )
  }
}

function normalizeAudioFormat(value) {
  if (typeof value !== 'string') return null
  const base = value.split(';')[0].trim().toLowerCase()
  return AUDIO_FORMATS.get(base) ?? null
}

export function validateImproveBody(body) {
  if (
    !isPlainObject(body) ||
    Object.keys(body).some((key) => key !== 'text')
  ) {
    throw new GroqServiceError(422, 'validation_failed', 'Enter a request to improve.', {
      fields: { text: 'Enter a request to improve.' },
    })
  }
  if (typeof body.text !== 'string' || !body.text.trim()) {
    throw new GroqServiceError(422, 'validation_failed', 'Enter a request to improve.', {
      fields: { text: 'Enter a request to improve.' },
    })
  }
  if (body.text.length > MAX_IMPROVE_INPUT_CHARS) {
    throw new GroqServiceError(
      422,
      'validation_failed',
      'The request is too long to improve.',
      {
        fields: {
          text: `Keep the request under ${formatLimit(MAX_IMPROVE_INPUT_CHARS)} characters.`,
        },
      },
    )
  }
  return { text: body.text.trim() }
}

function decodeBase64(value) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

export function validateTranscribeBody(body) {
  if (
    !isPlainObject(body) ||
    Object.keys(body).some((key) => key !== 'audio' && key !== 'mimeType')
  ) {
    throw new GroqServiceError(422, 'validation_failed', 'Check the recording and try again.', {
      fields: { audio: 'Record a short clip before transcribing.' },
    })
  }
  const format = normalizeAudioFormat(body.mimeType)
  if (!format) {
    throw new GroqServiceError(422, 'validation_failed', 'Unsupported audio format.', {
      fields: {
        mimeType:
          'Use a supported audio format such as webm, ogg, mp4, m4a, wav, mp3, or flac.',
      },
    })
  }
  if (typeof body.audio !== 'string' || !body.audio) {
    throw new GroqServiceError(422, 'validation_failed', 'Check the recording and try again.', {
      fields: { audio: 'Record a short clip before transcribing.' },
    })
  }
  const base64 = body.audio
  if (!BASE64_PATTERN.test(base64) || base64.length % 4 !== 0) {
    throw new GroqServiceError(422, 'validation_failed', 'The recording is not valid audio.', {
      fields: { audio: 'The recording is not valid audio. Record it again.' },
    })
  }
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const byteLength = (base64.length / 4) * 3 - padding
  if (byteLength <= 0) {
    throw new GroqServiceError(422, 'validation_failed', 'The recording is not valid audio.', {
      fields: { audio: 'The recording is not valid audio. Record it again.' },
    })
  }
  if (byteLength > MAX_AUDIO_BYTES) {
    throw new GroqServiceError(413, 'payload_too_large', 'The recording is too large.', {
      fields: { audio: 'Keep recordings under 60 seconds.' },
    })
  }
  let bytes
  try {
    bytes = decodeBase64(base64)
  } catch {
    throw new GroqServiceError(422, 'validation_failed', 'The recording is not valid audio.', {
      fields: { audio: 'The recording is not valid audio. Record it again.' },
    })
  }
  return { bytes, format }
}

function parseRetryAfter(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.ceil(seconds), 300)
  }
  const date = Date.parse(value)
  if (Number.isFinite(date)) {
    const secondsUntil = Math.ceil((date - Date.now()) / 1000)
    if (secondsUntil > 0) return Math.min(secondsUntil, 300)
  }
  return null
}

function mapGroqHttpError(response) {
  const status = Number(response?.status)
  if (status === 429) {
    const retryAfter = parseRetryAfter(response.headers?.get?.('Retry-After'))
    const wait = retryAfter
      ? ` Try again in ${retryAfter} seconds.`
      : ' Wait a moment and try again.'
    return new GroqServiceError(
      429,
      'groq_rate_limited',
      `Groq is rate limiting requests right now.${wait}`,
      { headers: retryAfter ? { 'Retry-After': String(retryAfter) } : undefined },
    )
  }
  if (status === 401) {
    return new GroqServiceError(
      502,
      'groq_auth_failed',
      'Groq did not accept the server API key (upstream 401). Check HUB_GROQ_API_KEY.',
    )
  }
  if (status === 403) {
    return new GroqServiceError(
      502,
      'groq_access_denied',
      'Groq denied access (upstream 403). Check the key account and model permissions.',
    )
  }
  if (status === 413) {
    return new GroqServiceError(413, 'payload_too_large', 'The request is too large for Groq.')
  }
  if (status === 400 || status === 404 || status === 422) {
    return new GroqServiceError(
      502,
      'groq_request_rejected',
      'Groq rejected the request. Check the Groq model configuration.',
    )
  }
  if (status >= 500) {
    return new GroqServiceError(
      502,
      'groq_unavailable',
      'Groq is temporarily unavailable. Try again.',
    )
  }
  return new GroqServiceError(
    502,
    'groq_unavailable',
    'Groq could not complete the request. Try again.',
  )
}

async function groqRequest(config, path, init, timeoutMs, parse) {
  if (!config.fetchImpl) {
    throw new GroqServiceError(502, 'groq_unavailable', 'Groq is unavailable right now. Try again.')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    let response
    try {
      response = await config.fetchImpl(`${config.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      })
    } catch (error) {
      if (
        controller.signal.aborted ||
        error?.name === 'AbortError' ||
        error?.name === 'TimeoutError'
      ) {
        throw new GroqServiceError(
          504,
          'groq_timeout',
          'Groq took too long to respond. Try again.',
        )
      }
      throw new GroqServiceError(502, 'groq_unavailable', 'Could not reach Groq. Try again.')
    }
    if (!response || typeof response.ok !== 'boolean') {
      throw new GroqServiceError(
        502,
        'groq_invalid_response',
        'Groq returned an unexpected response. Try again.',
      )
    }
    if (!response.ok) throw mapGroqHttpError(response)
    try {
      return await parse(response)
    } catch (error) {
      if (error instanceof GroqServiceError) throw error
      if (controller.signal.aborted) {
        throw new GroqServiceError(
          504,
          'groq_timeout',
          'Groq took too long to respond. Try again.',
        )
      }
      throw new GroqServiceError(
        502,
        'groq_invalid_response',
        'Groq returned an unexpected response. Try again.',
      )
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function improveRequest(config, body) {
  const { text } = validateImproveBody(body)
  requireGroqKey(config)
  return groqRequest(
    config,
    '/chat/completions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        model: config.textModel,
        messages: [
          { role: 'system', content: IMPROVE_INSTRUCTION },
          { role: 'user', content: text },
        ],
        temperature: 0.2,
        max_completion_tokens: GROQ_MAX_COMPLETION_TOKENS,
        stream: false,
      }),
    },
    config.improveTimeoutMs,
    async (response) => {
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new GroqServiceError(
          502,
          'groq_invalid_response',
          'Groq returned an unexpected response. Try again.',
        )
      }
      const content = payload?.choices?.[0]?.message?.content
      if (typeof content !== 'string' || !content.trim()) {
        throw new GroqServiceError(
          502,
          'groq_invalid_response',
          'Groq returned an empty suggestion. Try again.',
        )
      }
      const suggestion = content.trim()
      if (suggestion.length > MAX_IMPROVE_OUTPUT_CHARS) {
        throw new GroqServiceError(
          502,
          'groq_invalid_response',
          'Groq returned a suggestion that is too long. Try again.',
        )
      }
      return { suggestion }
    },
  )
}

export async function transcribeAudio(config, body) {
  const { bytes, format } = validateTranscribeBody(body)
  requireGroqKey(config)
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: format.contentType }), `dictation.${format.extension}`)
  form.append('model', config.transcribeModel)
  form.append('response_format', 'json')
  return groqRequest(
    config,
    '/audio/transcriptions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        Accept: 'application/json',
      },
      body: form,
    },
    config.transcribeTimeoutMs,
    async (response) => {
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new GroqServiceError(
          502,
          'groq_invalid_response',
          'Groq returned an unexpected response. Try again.',
        )
      }
      const transcript = payload?.text
      if (typeof transcript !== 'string' || !transcript.trim()) {
        throw new GroqServiceError(
          422,
          'empty_transcript',
          'No speech was detected in the recording. Try again.',
        )
      }
      return { transcript: transcript.trim() }
    },
  )
}
