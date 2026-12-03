import { useState } from 'react'
import { z } from 'zod'
import { useInstitutionDates } from '../../dashboard/institution-presentation'
import { useWorkspaceData } from '../../dashboard/use-workspace-data'
import { accessRequests, getAuthErrorMessage } from '../api/auth.api'
import { invitationRoles } from '../auth.schema'
import { can } from '../permissions'

const history = z.object({
  total: z.number(), counts: z.record(z.string(), z.number()),
  items: z.array(z.object({
    id: z.number(), name: z.string(), email: z.string(), status: z.string(),
    createdAt: z.number(), reviewedAt: z.number().nullable(), reviewer: z.string().nullable(),
    reason: z.string().nullable(), assignedRole: z.string().nullable(),
  })),
})
const states = ['pending', 'sending', 'failed', 'approved', 'declined'] as const

export function AccessQueuePage({ permissions }: { permissions: readonly string[] }) {
  const formats = useInstitutionDates()
  const approve = can(permissions, 'access_requests:approve')
  const reject = can(permissions, 'access_requests:reject')
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const { data, error: loadError, reload } = useWorkspaceData(
    `access-requests?${new URLSearchParams({ status, q: search, page: String(page) })}`, history,
  )

  async function review(id: number, role: string | null, reason?: string) {
    if (busy || !window.confirm(role ? `Approve and invite as ${role}?` : 'Decline this access request?')) return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const result = await accessRequests.review(id, role, reason)
      if (result === 'conflict') setError('This request has changed, is being processed, or has an active invitation.')
      if (result === 'delivery-failed') setError('Invitation delivery failed. You can retry from this request.')
      if (result === 'success') setNotice(role ? 'Invitation issued.' : 'Request declined.')
    } catch (cause) {
      setError(getAuthErrorMessage(cause))
    } finally {
      setBusy(false)
      reload()
    }
  }

  return <section aria-labelledby="access-queue-heading" className="grid gap-4">
    <h2 id="access-queue-heading" className="text-xl font-bold">Request history</h2>
    <dl className="member-profile-grid">
      {(['pending', 'approved', 'declined'] as const).map((item) => <div key={item}><dt className="capitalize">{item}</dt><dd>{data ? data.counts[item] ?? 0 : '—'}</dd></div>)}
    </dl>
    <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
      event.preventDefault()
      setSearch(String(new FormData(event.currentTarget).get('search') ?? '').trim())
      setPage(1)
    }}>
      <label className="grid gap-1">Applicant<input className="input max-w-full" type="search" name="search" maxLength={120} placeholder="Name or email" /></label>
      <label className="grid gap-1">Status<select className="select" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }}>
        <option value="">All statuses</option>
        {states.map((value) => <option key={value} value={value}>{value}</option>)}
      </select></label>
      <button className="btn btn-primary">Search</button>
    </form>
    {notice && <p role="status" className="form-notice">{notice}</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {loadError && <><p role="alert">{loadError}</p><button className="btn btn-sm w-fit" onClick={reload}>Try again</button></>}
    {!data && !loadError && <p role="status">Loading access requests…</p>}
    {data?.items.length === 0 && <p>No matching requests.</p>}
    {!!data?.items.length && <>
      <table className="dashboard-member-table">
        <thead><tr><th scope="col">Applicant</th><th scope="col">Status</th></tr></thead>
        <tbody>{data.items.map((item) => {
          const reviewable = ['pending', 'failed', 'sending'].includes(item.status)
          return <tr key={item.id}>
            <td>
              <details>
                <summary className="cursor-pointer font-semibold">{item.name}</summary>
                <div className="grid gap-2 py-2 [overflow-wrap:anywhere]">
                  <p>{item.email}</p>
                  <p>Submitted {formats.dateTime(item.createdAt * 1000)}</p>
                  {item.assignedRole && <p>Assigned role {item.assignedRole}</p>}
                  {item.reviewedAt && <p>Last reviewed {formats.dateTime(item.reviewedAt * 1000)}{item.reviewer ? ` by ${item.reviewer}` : ''}</p>}
                  {item.reason && <p>Rejection reason {item.reason}</p>}
                  {reviewable && approve && <form className="flex flex-wrap gap-2" onSubmit={(event) => {
                    event.preventDefault()
                    void review(item.id, String(new FormData(event.currentTarget).get('role')))
                  }}>
                    <select className="select select-sm max-w-full" name="role" aria-label="Assign role" defaultValue={item.assignedRole ?? ''} required>
                      <option value="" disabled>Choose a role</option>
                      {invitationRoles.map((role) => <option key={role}>{role}</option>)}
                    </select>
                    <button className="btn btn-sm btn-primary" disabled={busy}>Approve and invite</button>
                  </form>}
                  {reviewable && reject && <form className="flex flex-wrap gap-2" onSubmit={(event) => {
                    event.preventDefault()
                    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim()
                    if (reason) void review(item.id, null, reason)
                  }}>
                    <input className="input input-sm max-w-full" name="reason" aria-label="Rejection reason" placeholder="Rejection reason" maxLength={400} required />
                    <button className="btn btn-sm btn-outline" disabled={busy}>Decline</button>
                  </form>}
                </div>
              </details>
            </td><td><span className="dashboard-status capitalize" data-status={item.status}>{item.status}</span></td>
          </tr>
        })}</tbody>
      </table>
      <footer className="dashboard-panel-header">
        <span>{data.total} matching requests</span><div className="flex gap-2">
          <button className="btn btn-sm btn-outline" disabled={page === 1 || busy} onClick={() => setPage(page - 1)}>Previous</button>
          <button className="btn btn-sm btn-outline" disabled={page * 20 >= data.total || busy} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      </footer>
    </>}
  </section>
}
