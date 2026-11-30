import { apiFetch } from '../../../services/api-client'
import { activeSessionSchema, sessionResponseSchema } from '../auth.schema'
import type { AuthFailure, AuthService } from '../auth.types'

export class AuthError extends Error {
  constructor(readonly reason: AuthFailure) {
    super(reason)
  }
}

async function request(path: string, options: RequestInit = {}) {
  const timeout = AbortSignal.timeout(15_000)
  try {
    return await apiFetch(path, {
      ...options,
      credentials: 'include',
      cache: 'no-store',
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    })
  } catch {
    throw new AuthError('network')
  }
}

function post(path: string, body: object, signal?: AbortSignal) {
  return request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
}

const serverAuth: AuthService = {
  async signIn(credentials, signal) {
    const response = await post('api/auth/login', credentials, signal)
    if (response.status === 401) throw new AuthError('credentials')
    if (response.status === 429) throw new AuthError('rate-limited')
    if (!response.ok) throw new AuthError('unavailable')

    const session = sessionResponseSchema.safeParse(await response.json().catch(() => null))
    if (!session.success) throw new AuthError('unavailable')
    return session.data
  },

  async requestPasswordReset(email) {
    const response = await post('api/auth/password-reset', { email })
    if (response.status === 429) throw new AuthError('rate-limited')
    if (!response.ok) throw new AuthError('unavailable')
  },

  async signUp(details) {
    const response = await post('api/auth/register', details)
    if (response.status === 429) throw new AuthError('rate-limited')
    if (response.status !== 202) throw new AuthError('unavailable')
  },

  async getSession(signal) {
    const response = await request('api/auth/session', { signal })
    if (response.status === 401) return null
    if (!response.ok) throw new AuthError('unavailable')
    const session = activeSessionSchema.safeParse(await response.json().catch(() => null))
    if (!session.success) throw new AuthError('unavailable')
    return session.data
  },

  async signOut() {
    const response = await request('api/auth/logout', { method: 'POST' })
    if (response.status !== 204) throw new AuthError('unavailable')
  },
}

export const authService: AuthService =
  import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE === 'mock'
    ? {
        signIn: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.signIn(...args)),
        requestPasswordReset: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.requestPasswordReset(...args)),
        signUp: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.signUp(...args)),
        getSession: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.getSession(...args)),
        signOut: () => import('./auth.mock').then(({ mockAuth }) => mockAuth.signOut()),
      }
    : serverAuth

export function getAuthErrorMessage(error: unknown) {
  const messages: Record<AuthFailure, string> = {
    credentials: 'The email address or password is incorrect.',
    network: 'We couldn’t connect. Check your connection and try again.',
    unavailable: 'Campus360 is temporarily unavailable. Please try again shortly.',
    'rate-limited': 'Too many attempts. Please wait a moment and try again.',
  }

  return messages[error instanceof AuthError ? error.reason : 'unavailable']
}
