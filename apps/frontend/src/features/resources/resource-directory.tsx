import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { can } from '../auth/permissions'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { FacultyForm } from '../faculty/faculty-forms'
import { downloadStudentCsv } from '../students/student-data'
import { CsvImportDialog } from '../students/student-directory'
import { StudentLoad } from '../students/student-fields'
import { base, facilities, overview, path, rooms, settings, write, type Facility, type Scope } from './resource-data'
import { FacilityDialog, ResourceChoice, RoomDialog } from './resource-forms'

export function ResourceOverview({ institutionId }: Scope) {
  const { data, error, reload } = useWorkspaceData(path('overview'), overview)
  if (!data) return <StudentLoad error={error} reload={reload} label="resource statistics" />
  if (data.institutionId !== institutionId) return <p role="alert">The institution changed. Reload the workspace.</p>
  const peak = Math.max(1, ...data.distribution.map((item) => item.count))
  const tiles = [
    ['Total rooms', data.stats.rooms], ['Operational rooms', data.stats.operational],
    ['Inactive rooms', data.stats.inactive], ['Archived rooms', data.stats.archived],
    ['Operational seating capacity', data.stats.seats], ['Buildings with rooms', data.stats.buildings],
    ['Temporarily closed now', data.stats.temporarilyClosed],
  ] as const
  return <div className="grid gap-4">
    <dl className="department-metrics" aria-label="Resource totals">{tiles.map(([name, count]) =>
      <div key={name} className="dashboard-panel dashboard-metric"><dt>{name}</dt><dd>{count.toLocaleString()}</dd></div>)}</dl>
    <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Room distribution">
      <h2 className="font-semibold">Room distribution</h2>
      {data.distribution.length ? <ul className="dashboard-role-list">{data.distribution.map((item) => <li key={item.label}>
        <div><span>{item.label}</span><strong>{item.count}</strong></div>
        <div className="dashboard-role-track" aria-hidden="true"><span style={{ width: `${100 * item.count / peak}%` }} /></div>
      </li>)}</ul> : <p>No rooms to display.</p>}
      <Link className="text-link w-fit" to={`${base}/rooms`}>Open room directory</Link>
    </section>
  </div>
}

export function FacilitiesPage(scope: Scope) {
  return <div className="grid gap-4"><FacilityList kind="buildings" {...scope} /><FacilityList kind="floors" {...scope} /></div>
}

function FacilityList({ institutionId, permissions, kind }: Scope & { kind: 'buildings' | 'floors' }) {
  const [filters, setFilters] = useState({ q: '', page: '1', building: '' })
  const [building, setBuilding] = useState('')
  const [edit, setEdit] = useState<{ record?: Facility }>()
  const [notice, setNotice] = useState('')
  const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value))
  const { data, error, reload } = useWorkspaceData(path(`facilities/${kind}?${params}`), facilities)
  const canManage = can(permissions, 'resources:manage_facilities')
  const floor = kind === 'floors'
  const page = Number(filters.page)
  if (data && data.institutionId !== institutionId) return <p role="alert">The institution changed. Reload the workspace.</p>
  return <section className="dashboard-panel" aria-label={floor ? 'Floors' : 'Buildings'}>
    <header className="dashboard-panel-header"><h2>{floor ? 'Floors' : 'Buildings'}</h2>
      {canManage && <button className="btn btn-sm btn-primary" onClick={() => setEdit({})}>Create {floor ? 'floor' : 'building'}</button>}</header>
    {notice && <p className="student-notice" role="status">{notice}</p>}
    <form className="dashboard-panel-header dashboard-member-filters" onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      setFilters({ q: String(form.get('q')).trim(), page: '1', building })
    }}>
      <label>Search {kind}<input name="q" className="input input-sm w-full" type="search" placeholder="Name or code" maxLength={120} /></label>
      {floor && <ResourceChoice kind="buildings" label="Building" value={building} onChange={setBuilding} />}
      <button className="btn btn-sm btn-outline">Apply filters</button>
    </form>
    {!data ? <StudentLoad error={error} reload={reload} label={kind} /> : !data.items.length ? <p className="dashboard-message">No {kind} match these filters.</p>
      : <div className="member-table-scroll" tabIndex={0} role="region" aria-label={`${kind} table`}>
        <table className="dashboard-member-table"><thead><tr><th scope="col">Name</th><th scope="col">Code</th><th scope="col">ID</th>
          {floor && <><th scope="col">Building</th><th scope="col">Level</th></>}
          {canManage && <th scope="col">Actions</th>}</tr></thead>
          <tbody>{data.items.map((item) => <tr key={item.id}>
            <td>{item.name}{item.description && <small className="block">{item.description}</small>}</td><td>{item.code}</td><td>{item.id}</td>
            {floor && <><td>{item.building}</td><td>{item.level}</td></>}
            {canManage && <td><button className="btn btn-xs btn-outline" onClick={() => setEdit({ record: item })}>Edit {item.name}</button></td>}
          </tr>)}</tbody></table>
      </div>}
    {data && <footer className="dashboard-panel-header"><span>{data.total} matching {kind}</span>
      <PageButtons page={page} total={data.total} move={(next) => setFilters({ ...filters, page: String(next) })} /></footer>}
    {edit && <FacilityDialog kind={kind} current={edit.record} building={building} cancel={() => setEdit(undefined)} done={() => {
      setNotice(floor ? 'Floor saved.' : 'Building saved.'); setEdit(undefined); reload()
    }} />}
  </section>
}

export function PageButtons({ page, total, move }: { page: number; total: number; move: (page: number) => void }) {
  return <div className="flex gap-2">
    <button className="btn btn-sm" type="button" disabled={page <= 1} onClick={() => move(page - 1)}>Previous</button>
    <button className="btn btn-sm" type="button" disabled={page * 20 >= total || page >= 10000} onClick={() => move(page + 1)}>Next</button>
  </div>
}

export function RoomDirectory({ institutionId, permissions }: Scope) {
  const navigate = useNavigate()
  const [filters, setFilters] = useState<Record<string, string>>({ page: '1' })
  const [building, setBuilding] = useState('')
  const [department, setDepartment] = useState('')
  const [mode, setMode] = useState<'room' | 'import' | 'archive' | 'types'>()
  const [selected, setSelected] = useState<number[]>([])
  const [notice, setNotice] = useState('')
  const [exportError, setExportError] = useState('')
  const params = new URLSearchParams(filters)
  const { data, error, reload } = useWorkspaceData(path(`rooms?${params}`), rooms)
  const global = can(permissions, 'resources:read')
  const manage = global && can(permissions, 'resources:manage_rooms')
  const archive = global && can(permissions, 'resources:archive')
  const targets = data?.items.filter((item) => item.status === 'inactive' && selected.includes(item.id)) ?? []
  const page = Number(filters.page)
  if (data && data.institutionId !== institutionId) return <p role="alert">The institution changed. Reload the workspace.</p>
  return <section className="dashboard-panel" aria-label="Room directory">
    <header className="dashboard-panel-header"><h2>Room directory</h2><div className="flex flex-wrap gap-2">
      {manage && <button className="btn btn-sm btn-primary" onClick={() => setMode('room')}>Create room</button>}
      {global && can(permissions, 'resources:configure') && <button className="btn btn-sm btn-outline" onClick={() => setMode('types')}>Room types</button>}
      {manage && can(permissions, 'resources:import') && <button className="btn btn-sm btn-outline" onClick={() => setMode('import')}>Import CSV</button>}
      {global && can(permissions, 'resources:export') && <button className="btn btn-sm btn-outline" onClick={() => {
        setExportError('')
        void downloadStudentCsv('export', 'rooms.csv', 'resources').catch((cause: Error) => setExportError(cause.message))
      }}>Export CSV</button>}
      {archive && targets.length > 0 && <button className="btn btn-sm btn-outline" onClick={() => setMode('archive')}>Archive selected ({targets.length})</button>}
    </div></header>
    {notice && <p className="student-notice" role="status">{notice}</p>}
    {exportError && <p className="form-error" role="alert">{exportError}</p>}
    <form className="dashboard-message grid gap-3" onSubmit={(event) => {
      event.preventDefault()
      const fields = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value).trim()]).filter(([, value]) => value))
      setSelected([])
      setFilters({ ...fields, ...(building ? { building } : {}), ...(department ? { department } : {}), page: '1' })
    }}>
      <div className="dashboard-member-filters">
        <label>Search<input className="input input-sm" name="q" type="search" maxLength={120} placeholder="Name, room number, or building" /></label>
        <label>Status<select className="select select-sm" name="status"><option value="">All statuses</option>
          <option value="operational">Operational</option><option value="inactive">Inactive</option><option value="archived">Archived</option></select></label>
        <label>Sort by<select className="select select-sm" name="sort"><option value="name">Name</option><option value="number">Room number</option>
          <option value="capacity">Capacity</option><option value="building">Building</option></select></label>
        <label>Order<select className="select select-sm" name="direction"><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
        <button className="btn btn-sm btn-outline">Apply filters</button>
      </div>
      <details><summary className="cursor-pointer">Room filters</summary><div className="settings-grid mt-3">
        {global && <><ResourceChoice kind="buildings" label="Building" value={building} onChange={setBuilding} />
          <ResourceChoice kind="departments" label="Dedicated department" value={department} onChange={setDepartment} /></>}
        <label>Room type<input className="input" name="type" maxLength={160} placeholder="Exact room type" /></label>
        <label>Minimum seating<input className="input" type="number" name="capacity" min={1} max={50000} /></label>
        <label>Equipment<input className="input" name="equipment" maxLength={160} placeholder="Exact equipment name" /></label>
        <label>Allocation<select className="select" name="allocation"><option value="">Shared or dedicated</option><option value="shared">Shared</option><option value="dedicated">Dedicated</option></select></label>
      </div></details>
    </form>
    {!data ? <StudentLoad error={error} reload={reload} label="rooms" /> : !data.items.length ? <p className="dashboard-message">No rooms match these filters.</p>
      : <div className="member-table-scroll" tabIndex={0} role="region" aria-label="Room table">
        <table className="dashboard-member-table"><thead><tr>{archive && <th scope="col">Select</th>}<th scope="col">Room</th><th scope="col">Building and floor</th>
          <th scope="col">Type</th><th scope="col">Seats</th><th scope="col">Allocation</th><th scope="col">Status</th></tr></thead>
          <tbody>{data.items.map((item) => <tr key={item.id}>
            {archive && <td>{item.status === 'inactive' && <input type="checkbox" className="checkbox checkbox-sm" aria-label={`Select ${item.name}`}
              checked={selected.includes(item.id)} onChange={(event) => setSelected(event.currentTarget.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))} />}</td>}
            <td><Link className="text-link" to={`${base}/rooms/${item.id}`}>{item.name}</Link><br /><small>{item.number}</small></td>
            <td>{item.building} · {item.floor}</td><td>{item.roomType}</td><td>{item.capacity}</td><td>{item.department ?? 'Shared'}</td>
            <td><span className="dashboard-status capitalize" data-status={item.status === 'operational' ? 'approved' : 'pending'}>{item.status}</span></td>
          </tr>)}</tbody>
        </table>
      </div>}
    {data && <footer className="dashboard-panel-header"><span>{data.total} matching rooms</span>
      <PageButtons page={page} total={data.total} move={(next) => { setSelected([]); setFilters({ ...filters, page: String(next) }) }} /></footer>}
    {mode === 'room' && <RoomDialog cancel={() => setMode(undefined)} done={(id) => void navigate(`${base}/rooms/${id}`)} />}
    {mode === 'import' && <CsvImportDialog resource="resources" onClose={() => setMode(undefined)} onImported={reload} />}
    {mode === 'types' && <TypeDialog cancel={() => setMode(undefined)} done={() => { setMode(undefined); setNotice('Room types saved.') }} />}
    {mode === 'archive' && <FacultyForm title="Archive selected rooms?" action="Confirm archive" cancel={() => setMode(undefined)}
      submit={() => write('bulk-archive', 'POST', { rooms: targets.map(({ id, version }) => ({ id, version })) })}
      done={() => { setNotice('The selected rooms were archived.'); setMode(undefined); setSelected([]); reload() }}>
      <p>Archive {targets.length} inactive room records and preserve their maintenance history.</p>
    </FacultyForm>}
  </section>
}

function TypeDialog({ cancel, done }: { cancel: () => void; done: () => void }) {
  const { data, error, reload } = useWorkspaceData(path('types'), settings)
  const [draft, setDraft] = useState<string>()
  return <FacultyForm title="Room types" cancel={cancel} done={done} submit={() => {
    if (!data) throw new Error('Room types are still loading.')
    const src = draft ?? data.types.join('\n')
    return write('types', 'PUT', { version: data.version, types: src.split('\n').map((item) => item.trim()).filter(Boolean) })
  }}>
    {!data ? <StudentLoad error={error} reload={reload} label="room types" /> :
      <label>Room types, one per line<textarea className="textarea w-full" required maxLength={9000} value={draft ?? data.types.join('\n')}
        onChange={(event) => setDraft(event.currentTarget.value)} /></label>}
  </FacultyForm>
}
