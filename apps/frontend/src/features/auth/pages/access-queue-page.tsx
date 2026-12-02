import { useEffect, useState } from 'react'
import { Link, Navigate } from 'react-router'
import { Button } from '../../../components/ui/button'
import { accessRequests, getAuthErrorMessage } from '../api/auth.api'
import { can } from '../permissions'
import { invitationRoles } from '../auth.schema'

type Queue = Awaited<ReturnType<typeof accessRequests.list>>

export function AccessQueuePage({ permissions }: { permissions: readonly string[] }) {
  const approve = can(permissions, 'access_requests:approve')
  const reject = can(permissions, 'access_requests:reject')
  const [state, setState] = useState<Queue | null>(null)
  const [revision, reload] = useState(0)
  const [busy, setBusy] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const request = new AbortController()
    accessRequests.list(request.signal).then(
      (result) => { if (!request.signal.aborted) setState(result) },
      (cause: unknown) => { if (!request.signal.aborted) setError(getAuthErrorMessage(cause)) },
    )
    return () => request.abort()
  }, [revision])

  async function review(id: number, role: string | null) {
    if (busy !== null || !window.confirm(role ? `Approve this request and send an invitation for the ${role} role?` : 'Decline this access request?')) return
    setBusy(id)
    setError('')
    setNotice('')
    try {
      const result = await accessRequests.review(id, role)
      if (result === 'conflict') setError('This request is no longer available or is already being processed.')
      if (result === 'delivery-failed') setError('The invitation could not be delivered. Check mail configuration and retry.')
      if (result === 'success') setNotice(role ? 'Invitation issued.' : 'Request declined.')
      reload((value) => value + 1)
    } catch (cause) {
      setError(getAuthErrorMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  if (state?.access === 'sign-in') return <Navigate to="/login" replace />

  return (
    <section className="auth-card" aria-labelledby="access-queue-heading">
      <header className="auth-intro">
        <h1 id="access-queue-heading">Access requests</h1>
        <p>Review requests for the institutions you administer.</p>
      </header>
      {notice && <p className="form-notice" role="status">{notice}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!state && (error
        ? <Button onClick={() => { setError(''); reload((value) => value + 1) }}>Try again</Button>
        : <p role="status">Loading requests…</p>)}
      {state?.access === 'denied' && <p className="form-notice">Institution administrator access is required.</p>}
      {state?.access === 'allowed' && (
        state.queue.length ? (
          <ul className="grid gap-4">
            {state.queue.map((item) => (
              <li className="grid gap-2 rounded-box border border-base-300 p-4 [overflow-wrap:anywhere]" key={item.id}>
                <strong>{item.name}</strong>
                <p>{item.email}</p>
                <p>{item.institution}</p>
                {item.status === 'failed' && <p>Delivery failed. Approve again to retry.</p>}
                {item.status === 'sending' && <p>Delivery is in progress. Retry if it stays here for more than two minutes.</p>}
                <form onSubmit={(event) => {
                  event.preventDefault()
                  const role = new FormData(event.currentTarget).get('role')
                  if (typeof role === 'string' && role) void review(item.id, role)
                }}>
                  {approve && <><label htmlFor={`role-${item.id}`}>Assign role</label>
                  <select className="select mt-1 w-full" id={`role-${item.id}`} name="role" defaultValue={item.previous_role ?? ''} required>
                    <option value="" disabled>Choose a role</option>
                    {invitationRoles.map((role) => <option key={role} value={role}>{role}</option>)}
                  </select></>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {approve && <Button type="submit" disabled={busy !== null}>
                      {busy === item.id ? 'Processing…' : 'Approve and invite'}
                    </Button>}
                    {reject && <button className="btn btn-ghost" type="button" disabled={busy !== null} onClick={() => void review(item.id, null)}>
                      Decline
                    </button>}
                  </div>
                </form>
              </li>
            ))}
          </ul>
        ) : <p>No pending requests.</p>
      )}
      <Link className="back-link text-link" to="/workspace">Back to workspace</Link>
    </section>
  )
}
