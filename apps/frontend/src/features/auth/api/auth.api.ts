import { apiFetch } from '../../../services/api-client'
import { sessionResponseSchema } from '../auth.schema'
import type { AuthFailure, AuthService } from '../auth.types'

export class AuthError extends Error {
  constructor(readonly reason: AuthFailure) {
    super(reason)
  }
}

async function post(path: string, body: object, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(15_000)
  try {
    return await apiFetch(path, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch {
    throw new AuthError('network')
  }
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
}

export const authService: AuthService = {
  async signIn(credentials, signal) {
    if (import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE === 'mock') {
      const { mockAuth } = await import('./auth.mock')
      return mockAuth.signIn(credentials)
    }
    return serverAuth.signIn(credentials, signal)
  },

  async requestPasswordReset(email) {
    if (import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE === 'mock') {
      const { mockAuth } = await import('./auth.mock')
      return mockAuth.requestPasswordReset(email)
    }
    return serverAuth.requestPasswordReset(email)
  },

  async signUp(details) {
    if (import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE === 'mock') {
      const { mockAuth } = await import('./auth.mock')
      return mockAuth.signUp(details)
    }
    return serverAuth.signUp(details)
  },
}

export function getAuthErrorMessage(error: unknown) {
  const messages: Record<AuthFailure, string> = {
    credentials: 'The email address or password is incorrect.',
    network: 'We couldn’t connect. Check your connection and try again.',
    unavailable: 'Campus360 is temporarily unavailable. Please try again shortly.',
    'rate-limited': 'Too many attempts. Please wait a moment and try again.',
  }

  return messages[error instanceof AuthError ? error.reason : 'unavailable']
}
