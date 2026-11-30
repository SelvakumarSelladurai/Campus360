import { AuthError } from './auth.api'
import type { AuthService } from '../auth.types'

const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 900))
export const mockAuth: AuthService = {
  async signIn({ email, password }) {
    await delay()
    const address = email.toLowerCase()
    if (address === 'offline@example.test') throw new AuthError('network')
    if (address === 'selvakumardurai5973@gmail.com' && password === 'Campus@123') return { next: 'workspace' }
    if (address === 'multi@example.test' && password === 'Campus360Demo!') return { next: 'institution-selection' }
    throw new AuthError('credentials')
  },

  async requestPasswordReset() {
    await delay()
  },

  async signUp({ email }) {
    await delay()
    if (email.toLowerCase() === 'offline@example.test') throw new AuthError('network')
  },
}
