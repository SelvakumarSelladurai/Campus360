import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router'
import { Button } from '../../../components/ui/button'
import { Spinner } from '../../../components/ui/spinner'
import { authService, getAuthErrorMessage } from '../api/auth.api'
import type { ActiveSession } from '../auth.types'

type SessionState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; session: ActiveSession | null }

export function SessionPage({ institutionSelection = false }: { institutionSelection?: boolean }) {
  const navigate = useNavigate()
  const [state, setState] = useState<SessionState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [signingOut, setSigningOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')

  useEffect(() => {
    const request = new AbortController()
    authService.getSession(request.signal).then(
      (session) => {
        if (!request.signal.aborted) setState({ status: 'ready', session })
      },
      (error: unknown) => {
        if (!request.signal.aborted) setState({ status: 'error', message: getAuthErrorMessage(error) })
      },
    )
    return () => request.abort()
  }, [attempt])

  async function signOut() {
    setSigningOut(true)
    setLogoutError('')
    try {
      await authService.signOut()
      await navigate('/login', { replace: true })
    } catch (error) {
      setLogoutError(getAuthErrorMessage(error))
    } finally {
      setSigningOut(false)
    }
  }

  if (state.status === 'ready' && !state.session) return <Navigate to="/login" replace />
  const session = state.status === 'ready' ? state.session : null
  if (session && institutionSelection !== (session.memberships.length > 1)) {
    return <Navigate to={institutionSelection ? '/workspace' : '/select-institution'} replace />
  }

  return (
    <section className="auth-card" aria-labelledby="session-heading">
      <header className="auth-intro">
        <h1 id="session-heading">{institutionSelection ? 'Your institutions' : 'Institution workspace'}</h1>
        {session && <p>Signed in as {session.user.name} ({session.user.email}).</p>}
      </header>
      {state.status === 'loading' && <p className="form-notice" role="status">Checking your session…</p>}
      {state.status === 'error' && (
        <div className="auth-form">
          <p className="form-error" role="alert">{state.message}</p>
          <Button onClick={() => {
            setState({ status: 'loading' })
            setAttempt((previous) => previous + 1)
          }}>Try again</Button>
        </div>
      )}
      {session && (
        <div className="auth-form">
          {session.memberships.length > 0 ? (
            <ul className="list-disc pl-5">
              {session.memberships.map((membership) => <li key={membership.id}>{membership.name} · {membership.role}</li>)}
            </ul>
          ) : <p>Your account has no institution membership. Contact your institution for access.</p>}
          {institutionSelection && <p>Institution switching is pending workspace integration.</p>}
          {session.memberships.some((membership) => membership.role === 'administrator') && (
            <Link className="btn btn-outline min-h-[50px]" to="/workspace/access-requests">Review access requests</Link>
          )}
          {logoutError && <p className="form-error" role="alert">{logoutError}</p>}
          <Button onClick={signOut} disabled={signingOut}>
            {signingOut ? <><Spinner /> Signing out…</> : 'Sign out'}
          </Button>
        </div>
      )}
    </section>
  )
}
