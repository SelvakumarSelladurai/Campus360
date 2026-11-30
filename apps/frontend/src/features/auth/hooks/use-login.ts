import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { authService, getAuthErrorMessage } from '../api/auth.api'
import type { LoginCredentials } from '../auth.types'

export function useLogin() {
  const navigate = useNavigate()
  const pending = useRef<AbortController | null>(null)
  const [isPending, setIsPending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => () => pending.current?.abort(), [])

  async function signIn(credentials: LoginCredentials) {
    if (pending.current) return
    const request = new AbortController()
    pending.current = request
    setIsPending(true)
    setError('')
    try {
      const session = await authService.signIn(credentials, request.signal)
      if (request.signal.aborted) return
      await navigate(session.next === 'institution-selection' ? '/select-institution' : '/workspace', {
        replace: true,
      })
    } catch (cause) {
      if (!request.signal.aborted) setError(getAuthErrorMessage(cause))
    } finally {
      pending.current = null
      if (!request.signal.aborted) setIsPending(false)
    }
  }

  return { signIn, isPending, error }
}
