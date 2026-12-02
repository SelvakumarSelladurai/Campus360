import { useEffect, useRef, useState } from 'react'
import { Navigate } from 'react-router'
import { z } from 'zod'
import { apiFetch } from '../../services/api-client'
import { roleCatalog, workspaceRequest, type RoleCatalog } from './roles.api'

const schema = z.object({
  institutionId: z.number(),
  total: z.number().int().nonnegative(),
  roles: z.array(z.string()),
  roleNames: z.record(z.string(), z.string()),
  members: z.array(z.object({ id: z.number(), name: z.string(), email: z.string(), role: z.string(), roleName: z.string(), suspended: z.union([z.literal(0), z.literal(1)]) })),
})

type Directory = z.infer<typeof schema>

export function MemberDirectory({ institutionId, canManage }: { institutionId: number; canManage: boolean }) {
  const [query, setQuery] = useState({ search: '', page: 1, role: '', status: '', sort: 'name', direction: 'asc', revision: 0 })
  const [draft, setDraft] = useState('')
  const [roles, setRoles] = useState<string[]>([])
  const [roleNames, setRoleNames] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<Directory['members'][number] | null>(null)
  const [assignable, setAssignable] = useState<RoleCatalog['roles']>([])
  const [role, setRole] = useState('')
  const [suspended, setSuspended] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editError, setEditError] = useState('')
  const [notice, setNotice] = useState('')
  const details = useRef<HTMLDialogElement>(null)
  const [state, setState] = useState<Directory | 'error' | 'denied' | 'sign-in' | null>(null)

  useEffect(() => {
    const search = draft.trim()
    if (search === query.search) return
    const timer = window.setTimeout(() => {
      setState(null)
      setQuery((previous) => ({ ...previous, search, page: 1 }))
    }, 300)
    return () => window.clearTimeout(timer)
  }, [draft, query.search])

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ q: query.search, page: String(query.page), role: query.role, status: query.status, sort: query.sort, direction: query.direction })
    async function load() {
      try {
        const response = await apiFetch(`api/workspace/members?${params}`, {
          credentials: 'include',
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        })
        if (response.status === 401 || response.status === 403) {
          if (!controller.signal.aborted) setState(response.status === 401 ? 'sign-in' : 'denied')
          return
        }
        if (!response.ok) throw new Error('Member directory request failed')
        const result = schema.parse(await response.json())
        if (!controller.signal.aborted) {
          if (result.institutionId === institutionId) {
            setRoles(result.roles)
            setRoleNames(result.roleNames)
            setState(result)
          } else setState('denied')
        }
      } catch {
        if (!controller.signal.aborted) setState('error')
      }
    }
    void load()
    return () => controller.abort()
  }, [institutionId, query])

  function updateQuery(changes: Partial<typeof query>) {
    setState(null)
    setQuery((previous) => ({ ...previous, page: 1, ...changes, revision: previous.revision + 1 }))
  }

  async function openMember(member: Directory['members'][number]) {
    setSelected(member)
    setRole(member.role)
    setSuspended(Boolean(member.suspended))
    setEditError('')
    details.current?.showModal()
    if (!canManage || assignable.length) return
    try {
      const catalog = roleCatalog.parse(await workspaceRequest('roles'))
      setAssignable(catalog.roles.filter((item) => item.id !== 'super_admin'))
    } catch (cause) {
      setEditError(cause instanceof Error ? cause.message : 'Assignable roles could not load.')
    }
  }

  async function saveMember() {
    if (!selected || busy || !canManage || !window.confirm('Apply these membership changes?')) return
    setBusy(true)
    setEditError('')
    try {
      await workspaceRequest(`members/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role, suspended, expectedRole: selected.role, expectedSuspended: Boolean(selected.suspended) }),
      })
      details.current?.close()
      setNotice('Membership updated.')
      updateQuery({ page: query.page })
    } catch (cause) {
      setEditError(cause instanceof Error ? cause.message : 'The membership could not be updated.')
    } finally {
      setBusy(false)
    }
  }

  if (state === 'sign-in') return <Navigate to="/login" replace />

  return (
    <section className="dashboard-panel" id="member-directory" aria-labelledby="member-directory-heading" tabIndex={-1}>
      <header className="dashboard-panel-header">
        <h2 id="member-directory-heading">Member directory</h2>
        <form className="dashboard-directory-search" onSubmit={(event) => {
          event.preventDefault()
          updateQuery({ search: draft.trim() })
        }}>
          <label className="sr-only" htmlFor="member-search">Search by name, email, or role</label>
          <input id="member-search" name="search" className="input input-sm w-full" type="search" maxLength={120} placeholder="Name, email, or role" value={draft} onChange={(event) => setDraft(event.target.value)} />
          <button className="btn btn-sm btn-primary" type="submit">Search</button>
        </form>
      </header>
      {notice && <p className="dashboard-message" role="status">{notice}</p>}
      <div className="dashboard-panel-header dashboard-member-filters">
        <label>Role <select className="select select-sm" value={query.role} onChange={(event) => updateQuery({ role: event.target.value })}>
          <option value="">All roles</option>
          {roles.map((role) => <option key={role} value={role}>{roleNames[role] ?? role}</option>)}
        </select></label>
        <label>Status <select className="select select-sm" value={query.status} onChange={(event) => updateQuery({ status: event.target.value })}>
          <option value="">All statuses</option><option value="active">Active</option><option value="suspended">Suspended</option>
        </select></label>
        <label>Sort by <select className="select select-sm" value={query.sort} onChange={(event) => updateQuery({ sort: event.target.value })}>
          <option value="name">Name</option><option value="email">Email</option><option value="role">Role</option>
        </select></label>
        <button className="btn btn-sm btn-outline" type="button" onClick={() => updateQuery({ direction: query.direction === 'asc' ? 'desc' : 'asc' })}>
          {query.direction === 'asc' ? 'Ascending' : 'Descending'}
        </button>
      </div>

      {state === null && <div className="dashboard-message" role="status"><span className="sr-only">Loading members…</span><div className="dashboard-skeleton rounded-box" aria-hidden="true" /></div>}
      {state === 'denied' && <p className="dashboard-message" role="alert">Member directory access is unavailable.</p>}
      {state === 'error' && (
        <div className="dashboard-message">
          <p role="alert">Members couldn’t load.</p>
          <button className="btn btn-sm btn-outline mt-2" onClick={() => updateQuery({ page: query.page })}>Try again</button>
        </div>
      )}
      {state && typeof state === 'object' && (
        <>
          {state.members.length ? (
            <table className="dashboard-member-table">
              <thead><tr><th scope="col">Member</th><th scope="col">Role</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
              {state.members.map((member) => (
                <tr key={member.id}>
                  <td><div className="dashboard-member-identity"><span aria-hidden="true" className="dashboard-member-avatar">{member.name.trim().slice(0, 1).toUpperCase()}</span><div className="dashboard-request-person"><strong>{member.name}</strong><span>{member.email}</span></div></div></td>
                  <td><span className="dashboard-status capitalize">{member.roleName}</span>{!!member.suspended && <span className="ml-1 text-xs">Suspended</span>}</td>
                  <td><button type="button" className="btn btn-sm btn-ghost" aria-label={`View ${member.name}`} onClick={() => void openMember(member)}>View</button></td>
                </tr>
              ))}
              </tbody>
            </table>
          ) : <p className="dashboard-message" role="status">No members found.</p>}
          <footer className="dashboard-panel-header">
            <span className="text-sm" role="status">{state.total.toLocaleString()} matching {state.total === 1 ? 'member' : 'members'}</span>
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-sm btn-outline" disabled={query.page === 1} onClick={() => updateQuery({ page: query.page - 1 })}>Previous</button>
              <button className="btn btn-sm btn-outline" disabled={query.page * 10 >= state.total || query.page >= 100000} onClick={() => updateQuery({ page: query.page + 1 })}>Next</button>
            </div>
          </footer>
        </>
      )}
      <dialog ref={details} className="dashboard-member-dialog" aria-labelledby="member-details-title" onClose={() => setSelected(null)}>
        <h2 id="member-details-title">Member details</h2>
        {selected && <dl><dt>Name</dt><dd>{selected.name}</dd><dt>Email</dt><dd>{selected.email}</dd><dt>Role</dt><dd>{selected.roleName}</dd><dt>Status</dt><dd>{selected.suspended ? 'Suspended' : 'Active'}</dd></dl>}
        {selected && selected.role !== 'super_admin' && canManage && assignable.length > 0 && <form className="mb-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); void saveMember() }}>
          <label className="grid gap-1">Assign role<select className="select w-full" value={role} onChange={(event) => setRole(event.target.value)}>
            {!assignable.some((item) => item.id === role) && <option value={role}>{role}</option>}
            {assignable.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label className="flex items-center gap-2"><input type="checkbox" className="checkbox checkbox-sm" checked={suspended} onChange={(event) => setSuspended(event.target.checked)} />Suspend institution membership</label>
          <button className="btn btn-sm btn-primary w-fit" disabled={busy || (role === selected.role && suspended === Boolean(selected.suspended))}>{busy ? 'Saving…' : 'Save membership'}</button>
        </form>}
        {editError && <p className="form-error" role="alert">{editError}</p>}
        <form method="dialog"><button className="btn btn-sm btn-primary">Close</button></form>
      </dialog>
    </section>
  )
}
