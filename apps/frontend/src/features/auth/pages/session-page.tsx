import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router'
import { Button } from '../../../components/ui/button'
import { Spinner } from '../../../components/ui/spinner'
import AuthLayout from '../../../layouts/auth-layout'
import { authService, getAuthErrorMessage } from '../api/auth.api'
import type { ActiveSession } from '../auth.types'
import { canOpenWorkspace, workspacePermissions, type WorkspaceView } from '../permissions'
import { AuthBrandPanel } from '../components/auth-brand-panel'

const AdminDashboard = lazy(() => import('../../dashboard/admin-dashboard').then(({ AdminDashboard }) => ({ default: AdminDashboard })))

type SessionState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; session: ActiveSession | null }

export function SessionPage({ institutionSelection = false, view = 'overview' }: {
  institutionSelection?: boolean
  view?: WorkspaceView
}) {
  const navigate = useNavigate()
  const [state, setState] = useState<SessionState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [signingOut, setSigningOut] = useState(false)
  const [selecting, setSelecting] = useState<number | null>(null)
  const [actionError, setActionError] = useState('')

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
  }, [attempt, view])

  async function signOut() {
    setSigningOut(true)
    setActionError('')
    try {
      await authService.signOut()
      await navigate('/login', { replace: true })
    } catch (error) {
      setActionError(getAuthErrorMessage(error))
    } finally {
      setSigningOut(false)
    }
  }

  async function selectInstitution(id: number) {
    setSelecting(id)
    setActionError('')
    try {
      const session = await authService.selectInstitution(id)
      setState({ status: 'ready', session })
      if (session) await navigate('/workspace', { replace: true })
    } catch (error) {
      setActionError(getAuthErrorMessage(error))
    } finally {
      setSelecting(null)
    }
  }

  if (state.status === 'ready' && !state.session) return <Navigate to="/login" replace />
  const session = state.status === 'ready' ? state.session : null
  const active = session?.activeInstitution
  const canSwitch = (session?.memberships.length ?? 0) > 1
  if (session && institutionSelection && !canSwitch) return <Navigate to="/workspace" replace />
  if (session && !institutionSelection && canSwitch && !active) {
    return <Navigate to="/select-institution" replace />
  }
  if (session && active && !institutionSelection && view === 'overview' &&
    !canOpenWorkspace(session.permissions, 'overview') && canOpenWorkspace(session.permissions, 'faculty-portal')) {
    return <Navigate to="/workspace/faculty-portal" replace />
  }
  if (session && active && !institutionSelection && view === 'overview' &&
    !canOpenWorkspace(session.permissions, 'overview') && canOpenWorkspace(session.permissions, 'student-portal')) {
    return <Navigate to="/workspace/student-portal" replace />
  }
  if (session && active && !institutionSelection &&
    (view !== 'overview' || Object.keys(workspacePermissions).some((item) => canOpenWorkspace(session.permissions, item as WorkspaceView)))) {
    return (
      <Suspense fallback={<AuthLayout brandPanel={<AuthBrandPanel />}><p className="form-notice" role="status">Loading workspace…</p></AuthLayout>}><AdminDashboard
        view={view}
        permissions={session.permissions}
        presentation={session.presentation}
        onSettingsChanged={() => setAttempt((previous) => previous + 1)}
        key={active.id}
        institution={active}
        user={session.user}
        canSwitch={canSwitch}
        signingOut={signingOut}
        signOutError={actionError}
        onSignOut={() => void signOut()}
      /></Suspense>
    )
  }
  if (session && view !== 'overview') return <AuthLayout brandPanel={<AuthBrandPanel />}>
    <section className="auth-card"><h1 className="text-2xl font-bold">Access denied</h1>
      <p className="mt-2">An authorized institution membership is required for this page.</p>
      <Link className="back-link text-link" to="/workspace">Back to workspace</Link>
    </section>
  </AuthLayout>
  const busy = selecting !== null || signingOut

  const card = (
    <section className="auth-card" aria-labelledby="session-heading">
      <header className="auth-intro">
        <h1 id="session-heading">{institutionSelection ? 'Choose an institution' : active?.name ?? 'Institution workspace'}</h1>
        {session && <p>{institutionSelection
          ? 'Select the institution you want to work in.'
          : `Signed in as ${session.user.name} (${session.user.email}).`}</p>}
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
          {institutionSelection ? (
            <ul className="grid gap-3" aria-label="Your institutions">
              {session.memberships.map((membership) => (
                <li key={membership.id}>
                  <button
                    className="btn btn-outline h-auto min-h-[50px] w-full flex-col items-start gap-1 py-3 text-left whitespace-normal [overflow-wrap:anywhere]"
                    disabled={busy}
                    onClick={() => void selectInstitution(membership.id)}
                  >
                    <span>{membership.name}</span>
                    <span className="text-sm font-normal">
                      {selecting === membership.id ? 'Opening workspace…'
                        : `${membership.roleName}${active?.id === membership.id ? ' · Current institution' : ''}`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : active
            ? <p>Workspace role <strong>{active.roleName}</strong></p>
            : <p>Your account has no institution membership. Contact your institution for access.</p>}
          {!institutionSelection && canSwitch && (
            <Link className="btn btn-outline min-h-[50px]" to="/select-institution">Switch institution</Link>
          )}
          {institutionSelection && active && (
            <Link className="text-link" to="/workspace">Back to current workspace</Link>
          )}
          {actionError && <p className="form-error" role="alert">{actionError}</p>}
          <Button onClick={signOut} disabled={busy}>
            {signingOut ? <><Spinner /> Signing out…</> : 'Sign out'}
          </Button>
        </div>
      )}
    </section>
  )

  return institutionSelection ? card : <AuthLayout brandPanel={<AuthBrandPanel />}>{card}</AuthLayout>
}
