import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { can } from '../auth/permissions'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { directorySchema } from './department-schema'
import { DepartmentForm } from './department-form'

export function DepartmentDirectory({ institutionId, permissions }: { institutionId: number; permissions: readonly string[] }) {
  const [query, setQuery] = useState({ q: '', status: '', sort: 'name', direction: 'asc', page: '1' })
  const [created, setCreated] = useState(false)
  const navigate = useNavigate()
  const { data, error, reload } = useWorkspaceData(`departments?${new URLSearchParams(query)}`, directorySchema)

  if (data && data.institutionId !== institutionId) return <p className="form-error" role="alert">The active institution changed. Reload the workspace.</p>
  const cards = [
    ['Total departments', data?.stats.total], ['Active', data?.stats.active], ['Inactive', data?.stats.inactive],
    ['Assigned heads', data?.stats.withHead], ['Without head', data?.stats.withoutHead], ['Archived', data?.stats.archived],
  ] as const
  const peak = Math.max(1, ...(data?.distribution.map((item) => item.facultyCount) ?? []))

  return <div className="grid min-w-0 gap-4">
    <dl className="department-metrics" aria-label="Department totals">{cards.map(([label, total]) => (
      <div className="dashboard-panel dashboard-metric" key={label}><dt>{label}</dt><dd>{total ?? '—'}</dd></div>
    ))}</dl>
    {!!data?.distribution.length && <section className="dashboard-panel" aria-labelledby="department-faculty-chart">
      <header className="dashboard-panel-header"><h2 id="department-faculty-chart">Faculty assignments by department</h2></header>
      <ul className="dashboard-role-list">{data.distribution.map((item) => (
        <li key={item.id}><div><Link className="text-link" to={`/workspace/departments/${item.id}`}>{item.name}</Link><strong>{item.facultyCount}</strong></div>
          <div className="dashboard-role-track" aria-hidden="true"><span style={{ width: `${item.facultyCount / peak * 100}%` }} /></div></li>
      ))}</ul>
    </section>}
    <section className="dashboard-panel" aria-labelledby="department-directory-title">
      <header className="dashboard-panel-header"><h2 id="department-directory-title">Department directory</h2>
        {can(permissions, 'departments:create') && <button className="btn btn-primary btn-sm" type="button" onClick={() => setCreated(true)}>Create department</button>}
      </header>
      <form className="dashboard-panel-header dashboard-member-filters" onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        setQuery({ q: String(form.get('q') ?? '').trim(), status: String(form.get('status') ?? ''),
          sort: String(form.get('sort') ?? 'name'), direction: String(form.get('direction') ?? 'asc'), page: '1' })
      }}>
        <label>Search <input className="input input-sm max-w-full" name="q" type="search" placeholder="Name or code" maxLength={120} /></label>
        <label>Status <select className="select select-sm" name="status">
          <option value="">All</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="archived">Archived</option>
        </select></label>
        <label>Sort by <select className="select select-sm" name="sort"><option value="name">Name</option><option value="code">Code</option><option value="updated">Updated</option></select></label>
        <label>Order <select className="select select-sm" name="direction"><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
        <button type="submit" className="btn btn-sm btn-outline">Apply filters</button>
      </form>
      {error && <div className="dashboard-message"><p role="alert">{error}</p><button className="btn btn-sm mt-2" onClick={reload}>Try again</button></div>}
      {!data && !error && <div className="dashboard-message" role="status"><span className="sr-only">Loading departments…</span><div className="dashboard-skeleton rounded-box" /></div>}
      {data?.items.length === 0 && <p className="dashboard-message" role="status">No departments match these filters.</p>}
      {!!data?.items.length && <div className="member-table-scroll" tabIndex={0} role="region" aria-label="Departments table">
        <table className="dashboard-member-table"><thead><tr>
          <th scope="col">Department</th><th scope="col">Head</th><th scope="col">Status</th><th scope="col">Faculty</th><th scope="col">Staff</th>
        </tr></thead><tbody>{data.items.map((department) => <tr key={department.id}>
          <td><Link className="text-link" to={`/workspace/departments/${department.id}`}>{department.name}</Link><br /><span className="text-xs">{department.code}</span></td>
          <td>{department.headName ?? 'Unassigned'}</td><td><span className="dashboard-status capitalize" data-status={department.status === 'active' ? 'approved' : 'declined'}>{department.status}</span></td>
          <td>{department.facultyCount}</td><td>{department.staffCount}</td>
        </tr>)}</tbody></table>
      </div>}
      {data && <footer className="dashboard-panel-header"><span role="status">{data.total} matching departments</span><div className="flex gap-2">
        <button className="btn btn-sm btn-outline" disabled={query.page === '1'} onClick={() => setQuery({ ...query, page: String(Number(query.page) - 1) })}>Previous</button>
        <button className="btn btn-sm btn-outline" disabled={Number(query.page) * 15 >= data.total || Number(query.page) >= 10000} onClick={() => setQuery({ ...query, page: String(Number(query.page) + 1) })}>Next</button>
      </div></footer>}
    </section>
    <DepartmentForm open={created} onClose={() => setCreated(false)} onSaved={(id) => { setCreated(false); void navigate(`/workspace/departments/${id}`) }} />
  </div>
}
