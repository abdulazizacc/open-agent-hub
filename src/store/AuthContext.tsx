import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  ApiError,
  fetchSession,
  login as loginRequest,
  logout as logoutRequest,
  setApiCsrfToken,
  setApiUnauthorizedHandler,
} from '../api/client'
import {
  refreshGitHubActionsConfiguration,
  resetGitHubActionsConfiguration,
} from '../providers/githubActions'

type AuthStatus = 'checking' | 'signed_in' | 'signed_out'

interface AuthContextValue {
  status: AuthStatus
  notice: string | null
  signIn(password: string): Promise<void>
  signOut(): Promise<void>
  retrySessionCheck(): void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('checking')
  const [notice, setNotice] = useState<string | null>(null)
  const [checkVersion, setCheckVersion] = useState(0)

  useEffect(() => {
    let active = true
    setStatus('checking')
    setNotice(null)

    fetchSession()
      .then(async (session) => {
        if (!active) return
        if (session.authenticated) {
          await refreshGitHubActionsConfiguration()
          if (!active) return
        } else {
          resetGitHubActionsConfiguration()
        }
        setStatus(session.authenticated ? 'signed_in' : 'signed_out')
      })
      .catch((error: unknown) => {
        if (!active) return
        resetGitHubActionsConfiguration()
        setNotice(
          error instanceof Error
            ? error.message
            : 'Could not check your session. Check the server and try again.',
        )
        setStatus('signed_out')
      })

    return () => {
      active = false
    }
  }, [checkVersion])

  useEffect(() => {
    setApiUnauthorizedHandler(() => {
      setApiCsrfToken(null)
      resetGitHubActionsConfiguration()
      setNotice('Your session ended. Sign in again to continue.')
      setStatus('signed_out')
    })
    return () => setApiUnauthorizedHandler(null)
  }, [])

  const signIn = useCallback(async (password: string) => {
    await loginRequest(password)
    await refreshGitHubActionsConfiguration()
    setNotice(null)
    setStatus('signed_in')
  }, [])

  const signOut = useCallback(async () => {
    try {
      await logoutRequest()
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setApiCsrfToken(null)
        resetGitHubActionsConfiguration()
        setNotice(null)
        setStatus('signed_out')
        return
      }
      throw error
    }
    resetGitHubActionsConfiguration()
    setNotice(null)
    setStatus('signed_out')
  }, [])

  const retrySessionCheck = useCallback(() => {
    setCheckVersion((current) => current + 1)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({ status, notice, signIn, signOut, retrySessionCheck }),
    [status, notice, signIn, signOut, retrySessionCheck],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) {
    throw new Error('useAuth must be used inside AuthProvider.')
  }
  return value
}
