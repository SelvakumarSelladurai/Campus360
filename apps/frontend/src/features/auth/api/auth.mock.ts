import { AuthError } from './auth.api'
import type { ActiveSession, AuthService } from '../auth.types'

const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 900))
let activeSession: ActiveSession | null = null
export const mockAuth: AuthService = {
  async signIn({ email, password }, signal) {
    await delay()
    signal?.throwIfAborted()
    const address = email.toLowerCase()
    if (address === 'offline@example.test') throw new AuthError('network')
    const multi = address === 'multi@example.test' && password === 'Campus360Demo!'
    const single = address === 'selvakumardurai5973@gmail.com' && password === 'Campus@123'
    if (!multi && !single) throw new AuthError('credentials')
    const institution = { id: 1, name: 'Campus360 Demo Institution', role: 'student', roleName: 'Student' }
    activeSession = {
      user: { id: 1, name: 'Campus360 Demo', email: address },
      memberships: [institution],
      permissions: [],
      presentation: null,
      activeInstitution: multi ? null : institution,
    }
    if (multi) activeSession.memberships.push({ id: 2, name: 'Demo Partner Institution', role: 'student', roleName: 'Student' })
    return { next: multi ? 'institution-selection' : 'workspace' }
  },

  async requestPasswordReset() {
    await delay()
  },

  async verifyPasswordReset() {
    throw new AuthError('reset-code')
  },
  async completePasswordReset() {
    throw new AuthError('reset-link')
  },

  async acceptInvitation() {
    throw new AuthError('unavailable')
  },

  async getSession() {
    return activeSession
  },

  async selectInstitution(institutionId) {
    if (!activeSession) return null
    const institution = activeSession.memberships.find(({ id }) => id === institutionId)
    if (!institution) throw new AuthError('institution')
    activeSession = { ...activeSession, activeInstitution: institution }
    return activeSession
  },

  async signOut() {
    activeSession = null
  },
}
