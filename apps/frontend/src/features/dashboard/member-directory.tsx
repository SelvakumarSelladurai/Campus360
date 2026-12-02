import { useEffect, useRef, useState } from 'react'
import { Navigate } from 'react-router'
import { z } from 'zod'
import { apiFetch } from '../../services/api-client'

const schema = z.object({
  institutionId: z.number(),
  total: z.number().int().nonnegative(),
  roles: z.array(z.string()),
  members: z.array(z.object({ id: z.number(), name: z.string(), email: z.string(), role: z.string() })),
})

type Directory = z.infer<typeof schema>

export function MemberDirectory({ institutionId }: { institutionId: number }) {
  const [query, setQuery] = useState({ search: '', page: 1, role: '', sort: 'name', direction: 'asc', revision: 0 })
  const [draft, setDraft] = useState('')
  const [roles, setRoles] = useState<string[]>([])
  const [selected, setSelected] = useState<Directory['members'][number] | null>(null)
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
    const params = new URLSearchParams({ q: query.search, page: String(query.page), role: query.role, sort: query.sort, direction: query.direction })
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
      <div className="dashboard-panel-header dashboard-member-filters">
        <label>Role <select className="select select-sm" value={query.role} onChange={(event) => updateQuery({ role: event.target.value })}>
          <option value="">All roles</option>
          {roles.map((role) => <option key={role} value={role}>{role}</option>)}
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
                  <td><span className="dashboard-status capitalize">{member.role}</span></td>
                  <td><button type="button" className="btn btn-sm btn-ghost" aria-label={`View ${member.name}`} onClick={() => { setSelected(member); details.current?.showModal() }}>View</button></td>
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
        {selected && <dl><dt>Name</dt><dd>{selected.name}</dd><dt>Email</dt><dd>{selected.email}</dd><dt>Role</dt><dd>{selected.role}</dd></dl>}
        <form method="dialog"><button className="btn btn-sm btn-primary">Close</button></form>
      </dialog>
    </section>
  )
}
