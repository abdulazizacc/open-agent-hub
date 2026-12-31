export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly fields?: Record<string, string>

  constructor(
    status: number,
    code: string,
    message: string,
    fields?: Record<string, string>,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.fields = fields
  }
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface RequestOptions {
  method?: Method
  body?: unknown
  skipUnauthorizedHandler?: boolean
}

let csrfToken: string | null = null
let unauthorizedHandler: (() => void) | null = null

export function setApiCsrfToken(token: string | null) {
  csrfToken = token
}

export function getApiCsrfToken(): string | null {
  return csrfToken
}

export function setApiUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler
}

function parseFields(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const fields: Record<string, string> = {}
  for (const [key, fieldValue] of Object.entries(value)) {
    if (typeof fieldValue === 'string' && fieldValue) fields[key] = fieldValue
  }
  return Object.keys(fields).length > 0 ? fields : undefined
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (method !== 'GET' && csrfToken) {
    headers['X-CSRF-Token'] = csrfToken
  }

  let body: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }

  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers,
      body,
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError(
      0,
      'network_error',
      'Could not reach the hub server. Check your connection and try again.',
    )
  }

  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }

  if (!response.ok) {
    const envelope =
      typeof payload === 'object' && payload !== null && !Array.isArray(payload)
        ? (payload as { error?: unknown })
        : null
    const error =
      typeof envelope?.error === 'object' &&
      envelope.error !== null &&
      !Array.isArray(envelope.error)
        ? (envelope.error as { code?: unknown; message?: unknown; fields?: unknown })
        : null
    const code = typeof error?.code === 'string' ? error.code : 'request_failed'
    const message =
      typeof error?.message === 'string'
        ? error.message
        : `The request failed (HTTP ${response.status}).`
    const apiError = new ApiError(
      response.status,
      code,
      message,
      parseFields(error?.fields),
    )
    if (response.status === 401 && !options.skipUnauthorizedHandler) {
      unauthorizedHandler?.()
    }
    throw apiError
  }

  return payload as T
}
