import type { z } from 'zod'
import type { loginSchema, sessionResponseSchema, signupSchema } from './auth.schema'

export type LoginCredentials = z.infer<typeof loginSchema>
export type SignupDetails = z.infer<typeof signupSchema>
export type SessionResponse = z.infer<typeof sessionResponseSchema>
export type AuthFailure = 'credentials' | 'network' | 'unavailable' | 'rate-limited'

export interface AuthService {
  signIn(credentials: LoginCredentials, signal?: AbortSignal): Promise<SessionResponse>
  requestPasswordReset(email: string): Promise<void>
  signUp(details: SignupDetails): Promise<void>
}
