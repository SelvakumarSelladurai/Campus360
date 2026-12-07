import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { auditSchema, roleCatalog, workspaceRequest, type RoleCatalog } from './roles.api'

type Role = RoleCatalog['roles'][number]
const newRole: Role = { id: '', name: '', description: '', permissions: [], members: 0, version: 1, system: false }
const modules: Record<string, string> = {
  dashboard: 'Dashboard', members: 'Members', access_requests: 'Access Requests',
  roles: 'Roles & Permissions', permissions: 'Roles & Permissions', audit_logs: 'Audit Logs', settings: 'Campus Settings', departments: 'Departments', academic: 'Academic Management', students: 'Students', faculty: 'Faculty', resources: 'Classrooms and Resources',
}

export function RolesPage({ canEdit }: { canEdit: boolean }) {
  const [data, setData] = useState<RoleCatalog | null>(null)
  const [revision, refresh] = useState(0)
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('all')
  const [draft, setDraft] = useState<Role | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const request = new AbortController()
    workspaceRequest('roles', { signal: request.signal }).then((result) => {
      if (!request.signal.aborted) setData(roleCatalog.parse(result))
    }).catch((cause: unknown) => {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'Roles could not load.')
    })
    return () => request.abort()
  }, [revision])

  function open(role: Role) {
    setDraft(role)
    setError('')
    dialog.current?.showModal()
  }

  async function mutate(remove = false) {
    if (!draft || busy || draft.system || !canEdit) return
    if (!window.confirm(remove ? 'Delete this custom role?' : 'Save these role permissions?')) return
    setBusy(true)
    setError('')
    try {
      const id = encodeURIComponent(draft.id)
      await workspaceRequest(remove ? `roles/${id}?version=${draft.version}` : draft.id ? `roles/${id}` : 'roles', {
        method: remove ? 'DELETE' : draft.id ? 'PUT' : 'POST',
        body: remove ? undefined : JSON.stringify({
          name: draft.name, description: draft.description, permissions: draft.permissions, version: draft.version,
        }),
      })
      dialog.current?.close()
      setNotice(remove ? 'Role deleted.' : 'Role saved.')
      refresh((value) => value + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The role could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const visible = data?.roles.filter((role) =>
    (kind === 'all' || role.system === (kind === 'system'))
    && `${role.name} ${role.description}`.toLowerCase().includes(search.trim().toLowerCase()),
  )
  const groups: Record<string, RoleCatalog['catalog']> = {}
  for (const entry of data?.catalog ?? []) {
    const group = modules[entry.id.split(':')[0]] ?? 'Other'
    const entries = groups[group] ??= []
    entries.push(entry)
  }

  return (
    <section className="dashboard-panel" aria-labelledby="roles-title">
      <header className="dashboard-panel-header">
        <h2 id="roles-title">Role catalog</h2>
        {canEdit && <button className="btn btn-primary btn-sm" type="button" onClick={() => open(newRole)} disabled={!data}>Create role</button>}
      </header>
      <div className="dashboard-message grid gap-3">
        {notice && <p role="status">{notice}</p>}
        {!draft && error && <p role="alert">{error}</p>}
        {!data && (error ? <button className="btn btn-sm w-fit" onClick={() => { setError(''); refresh((value) => value + 1) }}>Try again</button> : <div role="status"><span className="sr-only">Loading roles…</span><div className="dashboard-skeleton rounded-box" /></div>)}
        {data && <>
          <p>{data.roles.filter((role) => role.system).length} system roles · {data.roles.filter((role) => !role.system).length} custom roles</p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1">Search roles<input className="input input-sm max-w-full" type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <label className="grid gap-1">Role type<select className="select select-sm" value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="all">All roles</option><option value="system">System</option><option value="custom">Custom</option>
            </select></label>
            <Link className="btn btn-sm btn-outline" to="/workspace/members">Manage member assignments</Link>
          </div>
        </>}
      </div>
      {visible?.length ? <table className="dashboard-member-table">
        <thead><tr><th scope="col">Role</th><th scope="col">Members</th><th scope="col">Permissions</th></tr></thead>
        <tbody>{visible.map((role) => <tr key={role.id}>
          <td><button className="text-link text-left" type="button" onClick={() => open(role)}>{role.name}</button><br />
            <span className="text-xs">{role.system ? 'System' : 'Custom'}{role.description && ` · ${role.description}`}</span></td>
          <td>{role.members}</td><td>{role.permissions.length}</td>
        </tr>)}</tbody>
      </table> : data && <p className="dashboard-message">No roles match these filters.</p>}

      <dialog ref={dialog} className="dashboard-member-dialog rbac-dialog" aria-labelledby="role-dialog-title" onClose={() => { setDraft(null); setError('') }}>
        {draft && <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void mutate() }}>
          <h2 id="role-dialog-title">{draft.id ? draft.name : 'Create role'}</h2>
          <fieldset className="grid gap-3" disabled={busy || draft.system || !canEdit}>
            <label className="grid gap-1">Role name<input className="input w-full" required maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            <label className="grid gap-1">Description<textarea className="textarea w-full" maxLength={400} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></label>
            {Object.entries(groups).map(([name, entries]) => {
              const editable = (entries ?? []).filter((entry) => entry.delegatable).map(({ id }) => id)
              const all = editable.length > 0 && editable.every((id) => draft.permissions.includes(id))
              return <fieldset className="rounded-box border border-base-300 p-3" key={name}>
                <legend className="px-1 font-semibold">{name}</legend>
                {!draft.system && editable.length > 0 && <button type="button" className="text-link text-sm" onClick={() => setDraft({
                  ...draft,
                  permissions: all ? draft.permissions.filter((id) => !editable.includes(id)) : [...new Set([...draft.permissions, ...editable])],
                })}>{all ? 'Clear module' : 'Select all in module'}</button>}
                {entries?.map(({ id, description, delegatable }) => <label className="mt-2 flex items-start gap-2" key={id}>
                  <input className="checkbox checkbox-sm" type="checkbox" disabled={!delegatable} checked={draft.permissions.includes(id)}
                    onChange={(e) => setDraft({ ...draft, permissions: e.target.checked ? [...draft.permissions, id] : draft.permissions.filter((p) => p !== id) })} />
                  <span>{description}</span>
                </label>)}
              </fieldset>
            })}
          </fieldset>
          {draft.system && <p className="text-sm">System roles are protected.</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="flex flex-wrap gap-2">
            {!draft.system && canEdit && <button className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Save role'}</button>}
            {!draft.system && draft.id && canEdit && <button className="btn btn-sm" type="button" disabled={busy || draft.members > 0} onClick={() => void mutate(true)}>Delete role</button>}
            <button className="btn btn-sm" type="button" disabled={busy} onClick={() => dialog.current?.close()}>Close</button>
          </div>
        </form>}
      </dialog>
    </section>
  )
}

export function AuditPage({ preview = false }: { preview?: boolean }) {
  const [rows, setRows] = useState<ReturnType<typeof auditSchema.parse> | null>(null)
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    workspaceRequest('audit-logs', { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setRows(auditSchema.parse(data)) })
      .catch(() => { if (!controller.signal.aborted) setError('Audit logs could not load.') })
    return () => controller.abort()
  }, [revision])
  return <section className="dashboard-panel">
    <header className="dashboard-panel-header"><h2>{preview ? 'Recent administrative activity' : 'Recent audit events'}</h2>
      {preview && <Link className="text-link" to="/workspace/audit-logs">View audit logs</Link>}
    </header>
    {error && <div className="dashboard-message"><p role="alert">{error}</p><button className="btn btn-sm" onClick={() => { setError(''); refresh(revision + 1) }}>Try again</button></div>}
    {!rows && !error && <p className="dashboard-message" role="status">Loading audit logs…</p>}
    {rows && (rows.length ? <ul className="dashboard-request-list">
      {(preview ? rows.slice(0, 5) : rows).map((row) => <li key={row.id}>
        <div className="dashboard-request-person"><strong>{row.action}</strong><span>Actor {row.actor_id ?? 'unavailable'} · Resource {row.resource}</span>
          <details><summary>Change details</summary><pre className="whitespace-pre-wrap text-xs">{JSON.stringify(row.details, null, 2)}</pre></details></div>
        <time>{new Date(row.created_at * 1000).toLocaleString()}</time>
      </li>)}</ul> : <p className="dashboard-message">No audit events yet.</p>)}
  </section>
}
