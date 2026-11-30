import { AuthError } from './auth.api'
import type { AuthService } from '../auth.types'

const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 900))

export const mockAuth: AuthService = {
  async signIn({ email }) {
    await delay()
    switch (email.toLowerCase()) {
      case 'demo@example.test':
        return { next: 'workspace' }
      case 'multi@example.test':
        return { next: 'institution-selection' }
      case 'offline@example.test':
        throw new AuthError('network')
      default:
        throw new AuthError('credentials')
    }
  },

  async requestPasswordReset() {
    await delay()
  },

  async signUp({ email }) {
    await delay()
    if (email.toLowerCase() === 'offline@example.test') throw new AuthError('network')
  },
}
