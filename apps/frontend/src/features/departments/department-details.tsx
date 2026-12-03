import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { can } from '../auth/permissions'
import { useInstitutionDates } from '../dashboard/institution-presentation'
import { workspaceRequest } from '../dashboard/roles.api'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { DepartmentForm } from './department-form'
import { candidateSchema, detailSchema } from './department-schema'

const sections = ['Overview', 'Faculty & staff', 'Activity history'] as const
type Action = { path: string; method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: object; message: string }

export function DepartmentDetails({ id, institutionId, permissions }: {
  id: string; institutionId: number; permissions: readonly string[]
}) {
  const endpoint = `departments/${encodeURIComponent(id)}`
  const [section, setSection] = useState<(typeof sections)[number]>('Overview')
  const [editing, setEditing] = useState(false)
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const { data, error, reload } = useWorkspaceData(`${endpoint}?page=${page}`, detailSchema)
  const dates = useInstitutionDates()
  const update = can(permissions, 'departments:update')
  const archive = can(permissions, 'departments:archive')
  const manage = can(permissions, 'departments:manage_members')
  const assignHead = can(permissions, 'departments:assign_hod')

  async function change(action: Action) {
    if (pending.current || !window.confirm(action.message)) return
    pending.current = true
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      await workspaceRequest(action.path, { method: action.method, body: action.body && JSON.stringify(action.body) })
      setNotice('Department updated.')
      reload()
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'The change could not be saved.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  if (error) return <div className="dashboard-panel dashboard-message">
    <p role="alert">{error}</p><button className="btn btn-sm mt-2" onClick={reload}>Try again</button>
    <Link className="text-link ml-2" to="/workspace/departments">Back to departments</Link>
  </div>
  if (!data) return <div className="dashboard-panel dashboard-skeleton" role="status"><span className="sr-only">Loading department…</span></div>
  const { department, assignments, assignmentCount, events, heads, previousAssignments } = data
  if (department.institution_id !== institutionId) return <p className="form-error" role="alert">Department access is unavailable.</p>
  const archived = department.status === 'archived'
  const active = department.status === 'active'
  const version = department.version

  function changeStatus(status: string) {
    const message = status === 'archived' ? 'Archive this department? Archival preserves its history and cannot be reversed.'
      : status === 'inactive' ? 'Deactivate this department? Its head will lose department access until it is active again.'
      : 'Activate this department?'
    void change({ path: `${endpoint}/status`, method: 'PATCH', body: { version, status }, message })
  }
  function changeHead(assignmentId: number | null) {
    void change({ path: `${endpoint}/head`, method: 'PUT', body: { version, assignmentId },
      message: assignmentId === null ? 'Remove this department head?' : 'Assign this faculty member as the department head?' })
  }

  return <section className="dashboard-panel" aria-labelledby="department-details-title">
    <header className="dashboard-panel-header">
      <div><h2 id="department-details-title">{department.name}</h2><p>{department.code} · <span className="capitalize">{department.status}</span></p></div>
      <Link className="text-link" to="/workspace/departments">Back to departments</Link>
    </header>
    <nav aria-label="Department sections" className="dashboard-panel-header settings-nav">
      {sections.map((item) => <button type="button" className="btn btn-sm" aria-pressed={section === item} key={item} onClick={() => setSection(item)}>{item}</button>)}
    </nav>
    <div className="dashboard-message grid gap-4">
      {notice && <p className="form-notice" role="status">{notice}</p>}
      {failure && <p className="form-error" role="alert">{failure}</p>}
      {section === 'Overview' && <>
        <dl className="member-profile-grid">
          <div><dt>Department head</dt><dd>{department.headName ?? 'Unassigned'}</dd></div>
          <div><dt>Faculty assignments</dt><dd>{department.facultyCount}</dd></div>
          <div><dt>Staff assignments</dt><dd>{department.staffCount}</dd></div>
          <div><dt>Official email</dt><dd>{department.email || 'Not set'}</dd></div>
          <div><dt>Contact number</dt><dd>{department.phone || 'Not set'}</dd></div>
          <div><dt>Established</dt><dd>{department.established_on ?? 'Unknown'}</dd></div>
          <div><dt>Created</dt><dd>{dates.dateTime(department.created_at * 1000)}</dd></div>
          <div><dt>Updated</dt><dd>{dates.dateTime(department.updated_at * 1000)}</dd></div>
        </dl>
        {department.description && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{department.description}</p>}
        {!archived && <div className="flex flex-wrap gap-2">
          {update && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => setEditing(true)}>Edit department</button>}
          {update && <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => changeStatus(active ? 'inactive' : 'active')}>{active ? 'Deactivate' : 'Activate'}</button>}
          {archive && !active && <button className="btn btn-sm btn-outline" disabled={busy || assignmentCount > 0} onClick={() => changeStatus('archived')}>Archive department</button>}
          {assignHead && department.headAssignmentId !== null && <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => changeHead(null)}>Remove head</button>}
        </div>}
        {archive && !active && !archived && assignmentCount > 0 && <p>End all faculty and staff assignments before archiving.</p>}
      </>}
      {section === 'Faculty & staff' && <>
        {!archived && active && manage && <CandidatePicker key={version} endpoint={endpoint} busy={busy} onPick={(memberId) =>
          void change({ path: `${endpoint}/assignments`, method: 'POST', body: { version, memberId }, message: 'Assign this member to the department?' })} />}
        {assignments.length ? <div className="member-table-scroll" role="region" aria-label="Department assignments" tabIndex={0}>
          <table className="dashboard-member-table"><thead><tr><th scope="col">Member</th><th scope="col">Role</th><th scope="col">Actions</th></tr></thead>
            <tbody>{assignments.map((member) => <tr key={member.id}>
              <td><strong>{member.name}</strong><br />{dates.date(member.startedAt * 1000)}</td>
              <td><span className="capitalize">{member.role}</span>{!member.available && ' · unavailable'}</td>
              <td><div className="flex flex-wrap gap-1">
                {member.id === department.headAssignmentId ? <span className="dashboard-status">Current head</span>
                  : active && assignHead && !!member.available && ['faculty', 'hod'].includes(member.role) &&
                    <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => changeHead(member.id)}>Assign as head</button>}
                {!archived && manage && member.id !== department.headAssignmentId &&
                  <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void change({
                    path: `${endpoint}/assignments/${member.id}?version=${version}`, method: 'DELETE', message: 'End this department assignment?',
                  })}>End assignment</button>}
              </div></td>
            </tr>)}</tbody>
          </table>
        </div> : <p>No assignments on this page.</p>}
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-sm btn-outline" disabled={page === 1 || busy} onClick={() => setPage(page - 1)}>Previous</button>
          <button className="btn btn-sm btn-outline" disabled={page * 25 >= assignmentCount || page >= 10000 || busy} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      </>}
      {section === 'Activity history' && <>
        <h3 className="font-semibold">Recent head assignments</h3>
        {heads.length ? <ul className="grid gap-2">{heads.map((entry) => <li key={entry.id}><strong>{entry.name}</strong> · {dates.dateTime(entry.startedAt * 1000)} to {entry.endedAt ? dates.dateTime(entry.endedAt * 1000) : 'Present'}</li>)}</ul> : <p>No head assignments recorded.</p>}
        <h3 className="font-semibold">Recently ended member assignments</h3>
        {previousAssignments.length ? <ul className="grid gap-2">{previousAssignments.map((entry) => <li key={entry.id}><strong>{entry.name}</strong> · {dates.date(entry.startedAt * 1000)} to {entry.endedAt ? dates.date(entry.endedAt * 1000) : 'Present'}</li>)}</ul> : <p>No ended assignments recorded.</p>}
        <h3 className="font-semibold">Recent administrative events</h3>
        {events.length ? <ul className="grid gap-2">{events.map((event) => <li key={event.id}>
          <strong>{event.action.replace('department.', '').replaceAll('_', ' ')}</strong> · {dates.dateTime(event.createdAt * 1000)} · Actor {event.actorId ?? 'unavailable'}
        </li>)}</ul> : <p>No administrative events recorded.</p>}
      </>}
    </div>
    <DepartmentForm existing={department} open={editing} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setNotice('Department saved.'); reload() }} />
  </section>
}

function CandidatePicker({ endpoint, busy, onPick }: { endpoint: string; busy: boolean; onPick: (id: number) => void }) {
  const [search, setSearch] = useState('')
  const { data, error, reload } = useWorkspaceData(`${endpoint}/candidates?${new URLSearchParams({ q: search })}`, candidateSchema)
  return <div className="settings-block">
    <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault()
      setSearch(String(new FormData(event.currentTarget).get('query') ?? '').trim())
    }}><label className="grid gap-1">Find a member<input className="input input-sm max-w-full" name="query" type="search" maxLength={120} /></label>
      <button className="btn btn-sm btn-outline">Search</button>
    </form>
    {error && <p role="alert">{error} <button type="button" className="text-link" onClick={reload}>Try again</button></p>}
    {!data && !error && <p role="status">Loading eligible members…</p>}
    {data?.length === 0 && <p>No eligible unassigned faculty or staff found.</p>}
    {!!data?.length && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault()
      const value = new FormData(event.currentTarget).get('member')
      if (value) onPick(Number(value))
    }}><label className="grid gap-1">Eligible member<select key={search} className="select select-sm max-w-full" name="member" defaultValue="" required>
      <option value="" disabled>Choose a member</option>{data.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.role}</option>)}
    </select></label><button className="btn btn-sm btn-primary" disabled={busy}>Add assignment</button></form>}
  </div>
}
