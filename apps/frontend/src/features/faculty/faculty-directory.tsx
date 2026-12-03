import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { z } from 'zod'
import { can } from '../auth/permissions'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { CsvImportDialog } from '../students/student-directory'
import { downloadStudentCsv, localDate } from '../students/student-data'
import { StudentLoad } from '../students/student-fields'
import { base, directory, mutate, options, overview, path, type Scope, type Summary } from './faculty-data'
import { FacultyChoice, FacultyForm } from './faculty-forms'

const emptyFilter = { q: '', status: '', designation: '', employment: '', sort: 'name', direction: 'asc', department: '', page: '1' }

export function FacultyDirectory({ institutionId, permissions }: Scope) {
  const [filter, setFilter] = useState(emptyFilter)
  const [department, setDepartment] = useState('')
  const [mode, setMode] = useState<'import' | 'options' | 'bulk'>()
  const [selected, setSelected] = useState<number[]>([])
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const query = new URLSearchParams(Object.entries(filter).filter(([, value]) => value))
  const list = useWorkspaceData(`faculty?${query}`, directory)
  const stats = useWorkspaceData(path('overview'), overview)
  const data = list.data
  const info = stats.data
  const manage = can(permissions, 'faculty:read')
  const mayArchive = manage && can(permissions, 'faculty:archive')
  const targets = data?.items.filter((row) => row.status === 'inactive' && selected.includes(row.id)) ?? []
  const page = Number(filter.page)
  if (data && data.institutionId !== institutionId || info && info.institutionId !== institutionId) return <p role="alert">The institution changed. Reload the workspace.</p>

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const field = (name: string) => String(form.get(name) ?? '').trim()
    setSelected([])
    setFilter({ q: field('q'), status: field('status'), designation: field('designation'), employment: field('employment'),
      sort: field('sort'), direction: field('direction'), department, page: '1' })
  }
  function refresh() { list.reload(); stats.reload() }

  return <div className="grid min-w-0 gap-4">
    <nav className="flex flex-wrap gap-2" aria-label="Faculty management">
      <Link className="btn btn-sm btn-outline" to={`${base}/offerings`}>Teaching offerings</Link>
      {manage && can(permissions, 'faculty:configure') && <button className="btn btn-sm btn-outline" onClick={() => setMode('options')}>Employment settings</button>}
    </nav>
    {!info ? <StudentLoad error={stats.error} reload={stats.reload} label="faculty analytics" /> : <>
      <dl className="department-metrics" aria-label="Faculty totals">
        {([['Total faculty', info.stats.total], ['Active', info.stats.active], ['Inactive', info.stats.inactive],
          ['Archived', info.stats.archived], ['Over weekly limits', info.stats.overloaded], ['Active without accounts', info.stats.unlinked]] as const)
          .map(([label, value]) => <div className="dashboard-panel dashboard-metric" key={label}><dt>{label}</dt><dd>{value.toLocaleString()}</dd></div>)}
      </dl>
      <section className="dashboard-panel dashboard-message" aria-label="Faculty by department">
        <h2 className="font-semibold">Active faculty by department</h2>
        {info.distribution.length ? <ul className="dashboard-role-list mt-2">{info.distribution.map((row) => <li key={row.label}>
          <div><span>{row.label}</span><strong>{row.count}</strong></div>
          <div className="dashboard-role-track" aria-hidden="true"><span style={{ width: `${100 * row.count / Math.max(...info.distribution.map((item) => item.count))}%` }} /></div>
        </li>)}</ul> : <p>No active faculty.</p>}
      </section>
    </>}
    <section className="dashboard-panel" aria-label="Faculty directory">
      <header className="dashboard-panel-header"><h2>Faculty directory</h2><div className="flex flex-wrap gap-2">
        {manage && can(permissions, 'faculty:create') && <Link className="btn btn-sm btn-primary" to={`${base}/onboard`}>Onboard faculty</Link>}
        {manage && can(permissions, 'faculty:create') && can(permissions, 'faculty:import') &&
          <button className="btn btn-sm btn-outline" onClick={() => setMode('import')}>Import CSV</button>}
        {manage && can(permissions, 'faculty:export') && <button className="btn btn-sm btn-outline" onClick={() => {
          setError('')
          void downloadStudentCsv('export', 'faculty.csv', 'faculty').catch((cause: Error) => setError(cause.message))
        }}>Export CSV</button>}
        {targets.length > 0 && <button className="btn btn-sm btn-outline" onClick={() => setMode('bulk')}>Archive selected ({targets.length})</button>}
      </div></header>
      {notice && <p className="student-notice" role="status">{notice}</p>}{error && <p className="form-error" role="alert">{error}</p>}
      <form className="dashboard-message grid gap-3" onSubmit={apply}>
        <div className="dashboard-member-filters">
          <label>Search <input className="input input-sm" name="q" type="search" maxLength={120} placeholder="Name or employee number" /></label>
          <label>Status <select className="select select-sm" name="status"><option value="">All</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="archived">Archived</option></select></label>
          <label>Sort by <select className="select select-sm" name="sort"><option value="name">Name</option><option value="employee">Employee number</option><option value="joined">Joining date</option></select></label>
          <label>Order <select className="select select-sm" name="direction"><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
          <button className="btn btn-sm btn-outline">Apply filters</button>
        </div>
        <details><summary className="cursor-pointer">Department and employment filters</summary>
          <div className="settings-grid mt-3">
            {manage && <FacultyChoice kind="departments" label="Department" value={department} onChange={setDepartment} />}
            <label>Designation<input className="input" name="designation" maxLength={160} /></label>
            <label>Employment type<input className="input" name="employment" maxLength={160} /></label>
          </div>
        </details>
      </form>
      {!data ? <StudentLoad error={list.error} reload={list.reload} label="faculty directory" /> : data.items.length ? <div className="member-table-scroll" role="region" aria-label="Faculty table" tabIndex={0}>
        <table className="dashboard-member-table"><thead><tr>{mayArchive && <th scope="col">Select</th>}<th scope="col">Faculty member</th><th scope="col">Department</th>
          <th scope="col">Employment</th><th scope="col">Status</th><th scope="col">Joined</th></tr></thead>
          <tbody>{data.items.map((row) => <tr key={row.id}>
            {mayArchive && <td>{row.status === 'inactive' && <input type="checkbox" className="checkbox checkbox-sm" aria-label={`Select ${row.name}`}
              checked={selected.includes(row.id)} onChange={(event) => setSelected(event.currentTarget.checked ? [...selected, row.id] : selected.filter((id) => id !== row.id))} />}</td>}
            <td><Link className="text-link" to={`${base}/${row.id}`}>{row.name}</Link><br /><small>{row.employeeNumber}</small></td>
            <td>{row.department}</td><td>{row.designation}<br /><small>{row.employmentType}</small></td><td className="capitalize">{row.status}</td><td>{row.joinedOn}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="dashboard-message" role="status">No faculty match these filters.</p>}
      {data && <footer className="dashboard-panel-header"><span>{data.total} matching faculty</span><div className="flex gap-2">
        <button className="btn btn-sm" disabled={page === 1} onClick={() => { setSelected([]); setFilter({ ...filter, page: String(page - 1) }) }}>Previous</button>
        <button className="btn btn-sm" disabled={page * 20 >= data.total || page >= 10000} onClick={() => { setSelected([]); setFilter({ ...filter, page: String(page + 1) }) }}>Next</button>
      </div></footer>}
    </section>
    {mode === 'import' && <CsvImportDialog resource="faculty" onClose={() => setMode(undefined)} onImported={refresh} />}
    {mode === 'options' && <OptionsDialog cancel={() => setMode(undefined)} saved={() => { setNotice('Employment options saved.'); setMode(undefined) }} />}
    {mode === 'bulk' && <BulkDialog targets={targets} cancel={() => setMode(undefined)} saved={() => {
      setMode(undefined); setSelected([]); setNotice('Selected faculty archived.'); refresh()
    }} />}
  </div>
}

function OptionsDialog({ cancel, saved }: { cancel: () => void; saved: () => void }) {
  const { data, error, reload } = useWorkspaceData(path('options'), options)
  if (!data) return <div className="dashboard-panel dashboard-message"><StudentLoad error={error} reload={reload} label="employment settings" /><button className="btn" onClick={cancel}>Close</button></div>
  const lines = (value: FormDataEntryValue | null) => String(value ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  return <OptionsForm key={data.version} data={data} lines={lines} cancel={cancel} saved={saved} />
}

function OptionsForm({ data, lines, saved, cancel }: {
  data: z.infer<typeof options>; lines: (value: FormDataEntryValue | null) => string[]; saved: () => void; cancel: () => void
}) {
  const [designations, setDesignations] = useState(data.designations.join('\n'))
  const [employmentTypes, setEmployment] = useState(data.employmentTypes.join('\n'))
  return <FacultyForm title="Employment settings" cancel={cancel} done={saved} submit={() => mutate('options', 'PUT', {
    version: data.version, designations: lines(designations), employmentTypes: lines(employmentTypes),
  })}>
    <p>Enter one option per line. Existing profiles retain their saved employment values.</p>
    <label>Designations<textarea className="textarea w-full" required maxLength={10_000} value={designations} onChange={(event) => setDesignations(event.currentTarget.value)} /></label>
    <label>Employment types<textarea className="textarea w-full" required maxLength={10_000} value={employmentTypes} onChange={(event) => setEmployment(event.currentTarget.value)} /></label>
  </FacultyForm>
}

function BulkDialog({ targets, saved, cancel }: { targets: Summary[]; saved: () => void; cancel: () => void }) {
  const [effective, setEffective] = useState(localDate)
  return <FacultyForm title="Archive selected faculty?" action="Confirm archive" cancel={cancel} done={saved}
    submit={() => mutate('bulk-archive', 'POST', { effectiveOn: effective, faculty: targets.map(({ id, version }) => ({ id, version })) })}>
    <p>Archive {targets.length} inactive profiles and retain department and teaching history.</p>
    <label>Effective date<input className="input" type="date" required value={effective} onChange={(event) => setEffective(event.currentTarget.value)} /></label>
  </FacultyForm>
}
