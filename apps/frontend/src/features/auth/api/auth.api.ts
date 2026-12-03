import { apiFetch } from '../../../services/api-client'
import { z } from 'zod'
import { accessQueueSchema, activeSessionSchema, sessionResponseSchema } from '../auth.schema'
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
    if (response.status === 403 || (import.meta.env.DEV && response.status === 404)) {
      throw new AuthError('sign-in-origin')
    }
    if (response.status === 429) throw new AuthError('rate-limited')
    if (!response.ok) throw new AuthError('unavailable')

    const session = sessionResponseSchema.safeParse(await response.json().catch(() => null))
    if (!session.success) throw new AuthError('unavailable')
    return session.data
  },

  async requestPasswordReset(email) {
    const response = await post('api/auth/password-reset', { email })
    if (response.status === 429) throw new AuthError('rate-limited')
    if (response.status !== 202) throw new AuthError('unavailable')
  },

  async verifyPasswordReset(email, code) {
    const response = await post('api/auth/password-reset/verify', { email, code })
    if (response.status === 410) throw new AuthError('reset-code')
    if (response.status === 429) throw new AuthError('rate-limited')
    if (!response.ok) throw new AuthError('unavailable')
    const result = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
      .safeParse(await response.json().catch(() => null))
    if (!result.success) throw new AuthError('unavailable')
    return result.data.token
  },

  async completePasswordReset(token, password) {
    const response = await post('api/auth/password-reset/complete', { token, password })
    if (response.status === 410) throw new AuthError('reset-link')
    if (response.status === 429) throw new AuthError('rate-limited')
    if (response.status !== 204) throw new AuthError('unavailable')
  },

  async acceptInvitation(token, details) {
    const response = await post('api/auth/invitations/accept', { ...details, token })
    if (response.status === 410) throw new AuthError('invitation')
    if (response.status === 429) throw new AuthError('rate-limited')
    if (response.status !== 204) throw new AuthError('unavailable')
  },

  async getSession(signal) {
    const response = await request('api/auth/session', { signal })
    if (response.status === 401) return null
    return parseActiveSession(response)
  },

  async selectInstitution(institutionId) {
    const response = await post('api/auth/session/institution', { institutionId })
    if (response.status === 401) return null
    if (response.status === 403) throw new AuthError('institution')
    return parseActiveSession(response)
  },

  async signOut() {
    const response = await request('api/auth/logout', { method: 'POST' })
    if (response.status !== 204) throw new AuthError('unavailable')
  },
}

async function parseActiveSession(response: Response) {
  if (!response.ok) throw new AuthError('unavailable')
  const session = activeSessionSchema.safeParse(await response.json().catch(() => null))
  if (!session.success) throw new AuthError('unavailable')
  return session.data
}

export const authService: AuthService =
  import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE === 'mock'
    ? {
        signIn: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.signIn(...args)),
        requestPasswordReset: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.requestPasswordReset(...args)),
        verifyPasswordReset: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.verifyPasswordReset(...args)),
        completePasswordReset: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.completePasswordReset(...args)),
        acceptInvitation: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.acceptInvitation(...args)),
        getSession: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.getSession(...args)),
        selectInstitution: (...args) => import('./auth.mock').then(({ mockAuth }) => mockAuth.selectInstitution(...args)),
        signOut: () => import('./auth.mock').then(({ mockAuth }) => mockAuth.signOut()),
      }
    : serverAuth

export const accessRequests = {
  async submit(details: { name: string; email: string; institution: string }) {
    const response = await post('api/auth/access-requests', details)
    if (response.status === 429) throw new AuthError('rate-limited')
    if (response.status !== 202) throw new AuthError('unavailable')
  },

  async list(signal: AbortSignal) {
    const response = await request('api/auth/access-requests', { signal })
    if (response.status === 401) return { access: 'sign-in' } as const
    if (response.status === 403) return { access: 'denied' } as const
    if (!response.ok) throw new AuthError('unavailable')
    const queue = accessQueueSchema.safeParse(await response.json().catch(() => null))
    if (!queue.success) throw new AuthError('unavailable')
    return { access: 'allowed', queue: queue.data } as const
  },

  async review(id: number, role: string | null, reason?: string) {
    const base = `api/auth/access-requests/${id}`
    const response = role
      ? await post(`${base}/approve`, { role })
      : await post(`${base}/decline`, { reason })
    if (response.status === 429) throw new AuthError('rate-limited')
    if (response.status === 409) return 'conflict'
    if (response.status === 503) return 'delivery-failed'
    if (response.status !== 204) throw new AuthError('unavailable')
    return 'success'
  },
}

export function getAuthErrorMessage(error: unknown) {
  const messages: Record<AuthFailure, string> = {
    'sign-in-origin': import.meta.env.DEV
      ? 'Open http://localhost:5173/login to sign in to the local Campus360 app.'
      : 'Sign-in is unavailable from this address. Open your institution’s Campus360 sign-in page.',
    credentials: 'The email address or password is incorrect.',
    institution: 'You no longer have access to this institution. Reload to see your available institutions.',
    invitation: 'This invitation is unavailable. Ask your institution for a new link.',
    'reset-code': 'This code is incorrect, expired, or out of attempts. Check the code or request a new one.',
    'reset-link': 'This password reset has expired or already been used. Start a new reset.',
    network: 'We couldn’t connect. Check your connection and try again.',
    unavailable: 'Campus360 is temporarily unavailable. Please try again shortly.',
    'rate-limited': 'Too many attempts. Please wait a moment and try again.',
  }

  return messages[error instanceof AuthError ? error.reason : 'unavailable']
}
