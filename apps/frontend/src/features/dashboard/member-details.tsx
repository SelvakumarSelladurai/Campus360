import { useState } from 'react'
import { Link } from 'react-router'
import { z } from 'zod'
import { can } from '../auth/permissions'
import { useInstitutionDates } from './institution-presentation'
import { workspaceRequest } from './roles.api'
import { useWorkspaceData } from './use-workspace-data'

const schema = z.object({
  id: z.number(), institutionId: z.number(), accountName: z.string(), email: z.string(),
  displayName: z.string().nullable(), joinedAt: z.number().nullable(), role: z.string(), roleName: z.string(),
  suspended: z.number(), archived: z.number(), permissions: z.array(z.string()),
  events: z.array(z.object({ id: z.number(), action: z.string(), actor_id: z.number().nullable(), created_at: z.number() })),
})

export function MemberDetails({ id, institutionId, permissions, userId }: {
  id: string; institutionId: number; permissions: readonly string[]; userId: number
}) {
  const formats = useInstitutionDates()
  const path = `members/${encodeURIComponent(id)}`
  const { data, error, reload } = useWorkspaceData(path, schema)
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const editable = !!data && data.institutionId === institutionId && can(permissions, 'members:update') && data.role !== 'super_admin'
  const lifecycle = editable && data.id !== userId && data.role !== 'administrator'

  async function change(endpoint: string, method: 'PATCH' | 'POST', payload: object, message: string) {
    if (busy || !window.confirm(message)) return
    setBusy(true)
    setActionError('')
    setNotice('')
    try {
      await workspaceRequest(endpoint, { method, body: JSON.stringify(payload) })
      setNotice('Member updated.')
      reload()
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'The change could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="dashboard-panel" aria-labelledby="profile-heading">
    <header className="dashboard-panel-header"><h2 id="profile-heading">Member profile</h2><Link className="text-link" to="/workspace/members">Back to directory</Link></header>
    <div className="dashboard-message grid gap-4">
      {notice && <p role="status" className="form-notice">{notice}</p>}
      {actionError && <p role="alert" className="form-error">{actionError}</p>}
      {error && <><p role="alert">{error}</p><button className="btn btn-sm w-fit" onClick={reload}>Try again</button></>}
      {!error && !data && <div role="status" className="dashboard-skeleton rounded-box"><span className="sr-only">Loading member profile…</span></div>}
      {data && data.institutionId !== institutionId && <p role="alert">Member access is unavailable.</p>}
      {data && data.institutionId === institutionId && <>
        <dl className="member-profile-grid">
          <div><dt>Institution display name</dt><dd>{data.displayName ?? data.accountName}</dd></div>
          <div><dt>Account name</dt><dd>{data.accountName}</dd></div>
          <div><dt>Contact email</dt><dd>{data.email}</dd></div>
          <div><dt>Role</dt><dd>{data.roleName}</dd></div>
          <div><dt>Membership</dt><dd>{data.archived ? 'Archived' : data.suspended ? 'Suspended' : 'Active'}</dd></div>
          <div><dt>Joined</dt><dd>{data.joinedAt ? formats.date(data.joinedAt * 1000) : 'Unknown'}</dd></div>
        </dl>
        {editable && !data.archived && <form className="grid gap-2" onSubmit={(event) => {
          event.preventDefault()
          const value = String(new FormData(event.currentTarget).get('displayName') ?? '').trim() || null
          void change(`${path}/profile`, 'PATCH', { displayName: value, expectedDisplayName: data.displayName }, 'Save the institution display name?')
        }}>
          <label className="grid gap-1">Institution display name<input key={data.displayName} name="displayName" className="input max-w-full" maxLength={120} defaultValue={data.displayName ?? ''} /></label>
          <button className="btn btn-primary btn-sm w-fit" disabled={busy}>Save display name</button>
        </form>}
        {lifecycle && <div className="flex flex-wrap gap-2">
          <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => void change(`${path}/archive`, 'PATCH',
            { archived: !data.archived, expectedArchived: Boolean(data.archived) }, data.archived ? 'Restore this membership?' : 'Archive this membership and remove institution access?')}>
            {data.archived ? 'Restore membership' : 'Archive membership'}
          </button>
          <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => void change('members/revoke-sessions', 'POST', { memberIds: [data.id] }, 'Revoke this member’s sessions for this institution?')}>Revoke sessions</button>
        </div>}
        <div><h3 className="font-bold">Effective permissions</h3>
          {data.permissions.length ? <ul className="mt-2 flex flex-wrap gap-2">{data.permissions.map((permission) => <li className="badge badge-outline" key={permission}>{permission}</li>)}</ul> : <p>No administrative permissions.</p>}
        </div>
        {can(permissions, 'audit_logs:read') && <div><h3 className="font-bold">Membership history</h3>
          {data.events.length ? <ul className="mt-2 grid gap-2">{data.events.map((event) => (
            <li key={event.id}>{event.action} · {formats.dateTime(event.created_at * 1000)} · Actor {event.actor_id ?? 'unavailable'}</li>
          ))}</ul> : <p>No events have been recorded for this membership.</p>}
        </div>}
      </>}
    </div>
  </section>
}
