import { ApiError, request, setApiCsrfToken } from './http'

export interface SessionResponse {
  authenticated: boolean
  csrfToken?: string
}

export async function fetchSession(): Promise<SessionResponse> {
  const session = await request<SessionResponse>('/api/auth/session', {
    skipUnauthorizedHandler: true,
  })
  if (session.authenticated && typeof session.csrfToken === 'string') {
    setApiCsrfToken(session.csrfToken)
    return session
  }
  setApiCsrfToken(null)
  return { authenticated: false }
}

export async function login(password: string): Promise<void> {
  const session = await request<SessionResponse>('/api/auth/login', {
    method: 'POST',
    body: { password },
    skipUnauthorizedHandler: true,
  })
  if (!session.authenticated || typeof session.csrfToken !== 'string') {
    setApiCsrfToken(null)
    throw new ApiError(
      502,
      'invalid_session_response',
      'The server returned an invalid session response.',
    )
  }
  setApiCsrfToken(session.csrfToken)
}

export async function logout(): Promise<void> {
  await request<{ ok: boolean }>('/api/auth/logout', {
    method: 'POST',
    skipUnauthorizedHandler: true,
  })
  setApiCsrfToken(null)
}
