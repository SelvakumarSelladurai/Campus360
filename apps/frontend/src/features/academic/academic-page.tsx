import { useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, useNavigate, useParams } from 'react-router'
import { can } from '../auth/permissions'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { AcademicLoad, AcademicPeriods, CalendarPage } from './academic-calendar'
import { academicPath, base, detail, directory, groups, overview, resources, scopedKinds, type Kind } from './academic-config'
import { AcademicRecordForm } from './academic-record-form'

type Scope = { institutionId: number; permissions: readonly string[] }
const manage = (permissions: readonly string[], kind: Kind) => can(permissions, `academic:${kind}_manage`) && can(permissions, 'academic:read')

function Overview({ institutionId, permissions }: Scope) {
  const { data, error, reload } = useWorkspaceData(academicPath('overview'), overview)
  if (!data) return <AcademicLoad error={error} retry={reload} label="academic overview" />
  if (data.institutionId !== institutionId) return <p role="alert">The active institution changed. Reload the workspace.</p>
  const counts = [
    ['Programs', data.stats.programs.total], ['Active programs', data.stats.programs.active],
    ['Subjects', data.stats.subjects.total], ['Active batches', data.stats.batches.active],
    ['Sections', data.stats.sections.total], ['Current academic year', data.currentYear ?? 'Unconfigured'],
  ] as const
  return <div className="grid gap-4">
    <dl className="department-metrics" aria-label="Academic overview">{counts.map(([label, value]) =>
      <div key={label} className="dashboard-panel dashboard-metric"><dt>{label}</dt><dd className="break-words">{value}</dd></div>)}</dl>
    <div className="grid gap-4 lg:grid-cols-2">
      {(['programs', 'subjects'] as const).map((kind) => {
        const distribution = data.distributions[kind]
        const peak = Math.max(1, ...distribution.map((item) => item.count))
        return <section className="dashboard-panel dashboard-message" key={kind} aria-label={kind === 'programs' ? 'Programs by department' : 'Subjects by classification'}>
          <h2 className="font-semibold mb-3">{kind === 'programs' ? 'Programs by department' : 'Subjects by classification'}</h2>
          {!distribution.length && <p>No records to display.</p>}
          <ul className="dashboard-role-list">{distribution.map((item) => <li key={item.label}>
            <div><span className="capitalize">{item.label}</span><strong>{item.count}</strong></div>
            <div className="dashboard-role-track" aria-hidden="true"><span style={{ width: `${item.count / peak * 100}%` }} /></div>
          </li>)}</ul>
        </section>
      })}
    </div>
    <section className="dashboard-panel dashboard-message" aria-labelledby="academic-events">
      <h2 className="font-semibold mb-2" id="academic-events">Upcoming academic events</h2>
      {can(permissions, 'academic:read') ? (data.events.length ? <ul>{data.events.map((event, index) =>
        <li key={index}>{event.name} · {event.start}</li>)}</ul> : <p>No upcoming events.</p>) : <p>Institution calendar access is restricted.</p>}
    </section>
  </div>
}

function Directory({ kind, institutionId, permissions }: Scope & { kind: Kind }) {
  const [filters, setFilters] = useState({ q: '', status: '', sort: 'name', direction: 'asc', page: '1' })
  const navigate = useNavigate()
  const ref = useRef<HTMLDialogElement>(null)
  const [creating, setCreating] = useState(false)
  useLayoutEffect(() => { if (creating && !ref.current?.open) ref.current?.showModal() }, [creating])
  const { data, error, reload } = useWorkspaceData(academicPath(`${kind}?${new URLSearchParams(filters)}`), directory)
  const descriptor = resources[kind]
  const page = Number(filters.page)
  const move = (value: number) => setFilters({ ...filters, page: String(value) })
  if (data && data.institutionId !== institutionId) return <p role="alert">The active institution changed. Reload the workspace.</p>
  return <section className="dashboard-panel" aria-label={descriptor.title}>
    <header className="dashboard-panel-header"><h2>{descriptor.title}</h2>
      {manage(permissions, kind) && <button type="button" className="btn btn-sm btn-primary" onClick={() => { if (creating && !ref.current?.open) ref.current?.showModal(); else setCreating(true) }}>Create {descriptor.singular}</button>}
    </header>
    <form className="dashboard-panel-header dashboard-member-filters" onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      setFilters({ q: String(form.get('q')).trim(), status: String(form.get('status')),
        sort: String(form.get('sort')), direction: String(form.get('direction')), page: '1' })
    }}>
      <label>Search <input className="input input-sm" name="q" type="search" maxLength={120} placeholder="Name or code" /></label>
      <label>Status <select name="status" className="select select-sm capitalize"><option value="">All statuses</option>
        {(kind === 'curricula' ? ['draft', 'published', 'archived'] : ['active', 'inactive', 'archived']).map((status) => <option key={status}>{status}</option>)}
      </select></label>
      <label>Sort by <select name="sort" className="select select-sm"><option value="name">Name</option><option value="code">Code</option><option value="updated">Last updated</option></select></label>
      <label>Order <select name="direction" className="select select-sm"><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
      <button className="btn btn-sm btn-outline">Apply filters</button>
    </form>
    {!data ? <AcademicLoad error={error} retry={reload} label={descriptor.title.toLowerCase()} /> : data.items.length ? <>
      <div className="member-table-scroll" role="region" tabIndex={0} aria-label={`${descriptor.title} directory`}>
        <table className="dashboard-member-table"><thead><tr><th scope="col">Name</th><th scope="col">Code</th><th scope="col">Status</th></tr></thead>
          <tbody>{data.items.map((record) => <tr key={record.id}>
            <td><Link className="text-link" to={`${base}/record/${kind}/${record.id}`}>{record.name}</Link></td>
            <td>{record.code}</td><td><span className="dashboard-status capitalize" data-status={record.status === 'active' || record.status === 'published' ? 'approved' : 'pending'}>{record.status}</span></td>
          </tr>)}</tbody>
        </table>
      </div>
    </> : <p className="dashboard-message" role="status">No {descriptor.title.toLowerCase()} match these filters.</p>}
    {data && <footer className="dashboard-panel-header"><span>{data.total} results</span><div className="flex gap-2">
      <button type="button" className="btn btn-sm" disabled={page === 1} onClick={() => move(page - 1)}>Previous</button>
      <button type="button" className="btn btn-sm" disabled={page * 15 >= data.total || page >= 10000} onClick={() => move(page + 1)}>Next</button>
    </div></footer>}
    <dialog ref={ref} className="modal" aria-label={`Create ${descriptor.singular}`} onClose={(event) => { if (!event.currentTarget.open) setCreating(false) }}>
      <div className="modal-box max-w-3xl"><h2 className="font-semibold mb-3">Create {descriptor.singular}</h2>
        {creating && <AcademicRecordForm kind={kind} canPublish={false} onCancel={() => ref.current?.close()}
          onSaved={(id) => { ref.current?.close(); void navigate(`${base}/record/${kind}/${id}`) }} />}
      </div>
    </dialog>
  </section>
}

function Details({ kind, id, institutionId, permissions }: Scope & { kind: Kind; id: string }) {
  const { data, error, reload } = useWorkspaceData(academicPath(`${kind}/${id}`), detail)
  const dialog = useRef<HTMLDialogElement>(null)
  const [mode, setMode] = useState<'edit' | 'revise' | 'archive'>()
  useLayoutEffect(() => { if (mode && !dialog.current?.open) dialog.current?.showModal() }, [mode])
  const [notice, setNotice] = useState('')
  const navigate = useNavigate()
  if (!data) return <AcademicLoad error={error} retry={reload} label="record" />
  if (data.institutionId !== institutionId) return <p role="alert">The active institution changed. Reload the workspace.</p>
  const { record } = data
  const publish = can(permissions, 'academic:curricula_publish')
  const back = groups.find((group) => group.kinds.includes(kind))?.path
  const semesters = record.semesterNames?.length ? record.semesterNames.map((_, index) => index + 1)
    : [...new Set(record.allocations?.map((item) => item.semester) ?? [])].sort((a, b) => a - b)
  return <section className="dashboard-panel dashboard-message grid gap-4" aria-labelledby="academic-record-title">
    <Link className="text-link w-fit" to={`${base}/${back ?? ''}`}>Back to {resources[kind].title.toLowerCase()}</Link>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 id="academic-record-title" className="text-xl font-semibold">{record.name}</h2><p className="capitalize">{record.code} · {record.status}</p></div>
      {manage(permissions, kind) && <div className="flex gap-2">
        {record.status === 'published' && <>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setMode('revise')}>Create revision</button>
          {publish && <button type="button" className="btn btn-sm" onClick={() => setMode('archive')}>Archive curriculum</button>}
        </>}
        {record.status !== 'archived' && record.status !== 'published' &&
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setMode('edit')}>Edit {resources[kind].singular}</button>}
      </div>}
    </div>
    <p role="status">{notice}</p>
    <dl className="settings-grid">{resources[kind].fields.map((field) => {
      const value = record[field.key]
      return <div key={field.key} className="min-w-0"><dt>{field.label}</dt><dd className="font-semibold break-words">{data.labels[field.key] ?? (Array.isArray(value) ? value.join(', ') : typeof value === 'string' || typeof value === 'number' ? value : '—')}</dd></div>
    })}</dl>
    {kind === 'curricula' && <section aria-label="Semester subject allocations" className="grid gap-4">
      <h3 className="font-semibold">Semester subject allocations</h3>
      {!record.allocations?.length && <p>No subjects allocated.</p>}
      {semesters.map((semester) => <div key={semester} className="settings-block"><h4 className="font-semibold">{record.semesterNames?.[semester - 1] ?? `Semester ${semester}`}</h4>
        <ul>{record.allocations?.filter((item) => item.semester === semester).map((item) => <li key={item.subjectId}>
          {item.name ?? `Subject #${item.subjectId}`} · {item.category}{item.credits !== undefined && ` · ${item.credits} credits`}
        </li>)}</ul>
      </div>)}
    </section>}
    <dialog ref={dialog} className="modal" aria-label={mode === 'revise' ? 'Create curriculum revision' : 'Manage academic record'} onClose={(event) => { if (!event.currentTarget.open) setMode(undefined) }}>
      <div className="modal-box max-w-3xl">
        <h2 className="font-semibold mb-3">{mode === 'revise' ? 'Create curriculum revision' : mode === 'archive' ? 'Archive curriculum?' : `Edit ${resources[kind].singular}`}</h2>
        {mode && <AcademicRecordForm kind={kind} record={record} revision={mode === 'revise'} canPublish={publish} onCancel={() => dialog.current?.close()}
          onSaved={(newId) => { dialog.current?.close(); if (newId !== record.id) void navigate(`${base}/record/${kind}/${newId}`); else { setNotice('Academic record saved.'); reload() } }} />}
      </div>
    </dialog>
  </section>
}

export default function AcademicPage(scope: Scope) {
  const { section, kind, academicId } = useParams()
  const full = can(scope.permissions, 'academic:read')
  const visible = groups.filter((group) => full || group.path === '' || group.kinds.some((item) => scopedKinds.includes(item)))
  const selected = visible.find((group) => group.path === (section ?? ''))
  const kinds = selected?.kinds.filter((item) => full || scopedKinds.includes(item)) ?? []
  const resource = (Object.keys(resources) as Kind[]).find((item) => item === kind)
  return <div className="grid gap-4 min-w-0">
    <nav className="dashboard-panel dashboard-message flex flex-wrap gap-2" aria-label="Academic Management">
      {visible.map((group) => <NavLink key={group.path} end to={group.path ? `${base}/${group.path}` : base}
        className={({ isActive }) => `btn btn-sm ${isActive ? 'btn-primary' : 'btn-ghost'}`}>{group.label}</NavLink>)}
      {(can(scope.permissions, 'resources:read') || can(scope.permissions, 'resources:read_assigned')) &&
        <NavLink to={base + '/resources'} className="btn btn-sm btn-ghost">Classrooms and Resources</NavLink>}
      {(can(scope.permissions, 'faculty:read') || can(scope.permissions, 'faculty:read_assigned')) &&
        <NavLink to={base + '/faculty'} className="btn btn-sm btn-ghost">Faculty</NavLink>}
      {can(scope.permissions, 'students:read') || can(scope.permissions, 'students:read_assigned')
        ? <NavLink to={base + '/students'} className="btn btn-sm btn-ghost">Students</NavLink> : null}
    </nav>
    {academicId && resource && (full || scopedKinds.includes(resource)) ? <Details key={`${resource}/${academicId}`} kind={resource} id={academicId} {...scope} />
      : !selected || academicId ? <p className="dashboard-message" role="alert">This academic page is unavailable.</p>
        : <>{selected.path === '' && <Overview {...scope} />}
          {selected.path === 'periods' && <AcademicPeriods institutionId={scope.institutionId} editable={can(scope.permissions, 'academic:periods_manage')} />}
          {selected.path === 'calendar' && <CalendarPage institutionId={scope.institutionId} />}
          {kinds.map((item) => <Directory key={item} kind={item} {...scope} />)}</>}
  </div>
}
