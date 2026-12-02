import type { z } from 'zod'
import type { activeSessionSchema, loginSchema, sessionResponseSchema, signupSchema } from './auth.schema'

export type LoginCredentials = z.infer<typeof loginSchema>
export type SignupDetails = z.infer<typeof signupSchema>
export type SessionResponse = z.infer<typeof sessionResponseSchema>
export type ActiveSession = z.infer<typeof activeSessionSchema>
export type AuthFailure = 'credentials' | 'institution' | 'invitation' | 'reset-code' | 'reset-link' | 'network' | 'unavailable' | 'rate-limited' | 'sign-in-origin'

export interface AuthService {
  signIn(credentials: LoginCredentials, signal?: AbortSignal): Promise<SessionResponse>
  requestPasswordReset(email: string): Promise<void>
  verifyPasswordReset(email: string, code: string): Promise<string>
  completePasswordReset(token: string, password: string): Promise<void>
  acceptInvitation(token: string, details: SignupDetails): Promise<void>
  getSession(signal?: AbortSignal): Promise<ActiveSession | null>
  selectInstitution(institutionId: number): Promise<ActiveSession | null>
  signOut(): Promise<void>
}
