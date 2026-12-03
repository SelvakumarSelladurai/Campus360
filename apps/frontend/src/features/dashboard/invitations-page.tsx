import { useContext, useState } from 'react'
import { z } from 'zod'
import { invitationRoles } from '../auth/auth.schema'
import { InstitutionPresentation, useInstitutionDates } from './institution-presentation'
import { workspaceRequest } from './roles.api'
import { useWorkspaceData } from './use-workspace-data'

const schema = z.object({ total: z.number(), items: z.array(z.object({
  id: z.number(), email: z.string(), role: z.string(), status: z.string(), expiresAt: z.number(),
  delivery: z.string().nullable(), linked: z.number(), replaced: z.number(), replacesId: z.number().nullable(),
})) })

export function InvitationsPage() {
  const region = useContext(InstitutionPresentation)
  const formats = useInstitutionDates()
  const [page, setPage] = useState(1)
  const { data, error, reload } = useWorkspaceData(`invitations?page=${page}`, schema)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)

  async function send(path: string, message: string, body?: object) {
    if (busy || !window.confirm(message)) return
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      await workspaceRequest(path, { method: 'POST', body: body && JSON.stringify(body) })
      setNotice(path.endsWith('/revoke') ? 'Invitation revoked.' : 'Invitation issued.')
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'The invitation could not be updated.')
    } finally {
      reload()
      setBusy(false)
    }
  }

  return <section className="dashboard-panel" aria-labelledby="invitations-title">
    <header className="dashboard-panel-header"><h2 id="invitations-title">Member invitations</h2></header>
    <div className="dashboard-message grid gap-3">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        void send('invitations', 'Send a one-time activation link?', { email: form.get('email'), role: form.get('role') || null })
      }}>
        <label className="grid gap-1">Institutional email<input className="input max-w-full" type="email" name="email" maxLength={254} required /></label>
        <label className="grid gap-1">Role<select className="select max-w-full" name="role" defaultValue="">
          <option value="">Institution default ({region?.defaultRole ?? 'student'})</option>
          {invitationRoles.map((role) => <option key={role}>{role}</option>)}
        </select></label>
        <button className="btn btn-primary" disabled={busy}>Send invitation</button>
      </form>
      {notice && <p role="status" className="form-notice">{notice}</p>}
      {failure && <p role="alert" className="form-error">{failure}</p>}
      {error && <><p role="alert">{error}</p><button className="btn btn-sm w-fit" onClick={reload}>Try again</button></>}
      {!error && !data && <p role="status">Loading invitations…</p>}
      {data?.items.length === 0 && <p>No invitations yet.</p>}
    </div>
    {data && <><ul className="dashboard-request-list">
      {data.items.map((item) => <li key={item.id}>
        <div className="dashboard-request-person"><strong>{item.email}</strong>
          <span>{item.role} · Expires {formats.dateTime(item.expiresAt * 1000)}</span>
          {item.replacesId && <span>Replaces invitation #{item.replacesId}</span>}
        </div>
        <span className="dashboard-status capitalize">{item.delivery === 'failed' && item.status === 'pending' ? 'Delivery failed' : item.status}</span>
        <div className="flex flex-wrap gap-1">
          {!item.linked && !item.replaced && item.status !== 'accepted' && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void send(`invitations/${item.id}/resend`, 'Send a replacement link and invalidate the previous link?')}>Resend</button>}
          {item.status === 'pending' && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void send(`invitations/${item.id}/revoke`, 'Revoke this invitation?')}>Revoke</button>}
        </div>
      </li>)}
    </ul><footer className="dashboard-panel-header">
      <span>{data.total} invitations</span><div className="flex gap-2">
        <button className="btn btn-sm btn-outline" disabled={page === 1 || busy} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="btn btn-sm btn-outline" disabled={page * 20 >= data.total || busy} onClick={() => setPage(page + 1)}>Next</button>
      </div>
    </footer></>}
  </section>
}
