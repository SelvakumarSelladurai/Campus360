import { useRef, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { Link } from 'react-router'
import { can } from '../auth/permissions'
import { workspaceRequest } from '../dashboard/roles.api'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import {
  changeStudent, downloadStudentCsv, importSchema, listSchema, localDate, overviewSchema, studentBase, studentPath, studentStatus,
  type ChoiceKind, type ListItem,
} from './student-data'
import { StudentChoices, StudentDialog, StudentLoad } from './student-fields'

type Scope = { institutionId: number; permissions: readonly string[] }
const refFilters = [
  ['departmentId', 'departments', 'Department'], ['programId', 'programs', 'Program'],
  ['batchId', 'batches', 'Batch'], ['sectionId', 'sections', 'Section'],
] as const satisfies readonly (readonly [string, ChoiceKind, string])[]
type FilterKey = typeof refFilters[number][0]
const defaultFilters = { q: '', status: '', sort: 'name', direction: 'asc', semester: '', page: '1' }
const columnList = ['Email', 'Registration', 'Roll number', 'Program', 'Batch and section', 'Status'] as const
type Column = typeof columnList[number]

function StudentName({ item }: { item: ListItem }) {
  const initials = item.name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase()
  return <Link className="student-name text-link" to={`${studentBase}/${item.id}`}>
    <span className="student-avatar" aria-hidden="true">{initials}</span><span>{item.name}</span>
  </Link>
}

export function StudentDirectory({ institutionId, permissions }: Scope) {
  const [query, setQuery] = useState(defaultFilters)
  const [refs, setRefs] = useState<Partial<Record<FilterKey, string>>>({})
  const [hidden, setHidden] = useState<Column[]>([])
  const [importOpen, setImportOpen] = useState(false)
  const [exportError, setExportError] = useState('')
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [selected, setSelected] = useState<number[]>([])
  const [notice, setNotice] = useState('')
  const personal = can(permissions, 'students:personal_read')
  const manageable = can(permissions, 'students:read')
  const mayArchive = manageable && can(permissions, 'students:archive')
  const columns = columnList.filter((column) => !hidden.includes(column) && (column !== 'Email' || personal))
  const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== ''))
  const directory = useWorkspaceData(`students?${params}`, listSchema)
  const overview = useWorkspaceData(studentPath('overview'), overviewSchema)
  const overviewData = overview.data
  const data = directory.data
  const page = Number(query.page)
  const archivable = data?.items.filter((item) => ['withdrawn', 'graduated'].includes(item.status)) ?? []
  const targets = archivable.filter((item) => selected.includes(item.id))

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSelected([])
    const form = new FormData(event.currentTarget)
    setQuery({
      q: String(form.get('q')).trim(), status: String(form.get('status')), sort: String(form.get('sort')),
      direction: String(form.get('direction')), semester: String(form.get('semester')), page: '1', ...refs,
    })
  }
  const columnValue = (item: ListItem, column: Column) => {
    switch (column) {
      case 'Email': return item.email || '—'
      case 'Registration': return item.registrationNumber
      case 'Roll number': return item.rollNumber
      case 'Program': return item.program
      case 'Batch and section': return `${item.batch} · ${item.section} · Semester ${item.semester}`
      case 'Status': return <span className="dashboard-status capitalize" data-status={item.status === 'active' ? 'approved' : 'pending'}>{item.status}</span>
    }
  }
  if ((data && data.institutionId !== institutionId) || (overviewData && overviewData.institutionId !== institutionId)) {
    return <p role="alert">The active institution changed. Reload the workspace.</p>
  }

  return <div className="grid min-w-0 gap-4">
    {overviewData ? <>
      <dl className="department-metrics" aria-label="Student totals">
        {([
          ['Total students', overviewData.stats.total], ['Active students', overviewData.stats.active],
          ['New admissions · 30 days', overviewData.stats.newAdmissions], ['Graduated', overviewData.stats.graduated],
          ['Withdrawn', overviewData.stats.withdrawn], ['Inactive or on leave', overviewData.stats.inactive],
        ] as const).map(([label, count]) => <div className="dashboard-panel dashboard-metric" key={label}>
          <dt>{label}</dt><dd>{count.toLocaleString()}</dd>
        </div>)}
      </dl>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="dashboard-panel dashboard-message" aria-label="Recent admissions">
          <h2 className="font-semibold mb-2">Recent admissions</h2>
          {overviewData.recent.length ? <ul className="grid gap-2">{overviewData.recent.map((item) => <li key={item.id}>
            <StudentName item={item} /><small>{item.program} · {item.admittedOn}</small>
          </li>)}</ul> : <p>No students have been admitted.</p>}
        </section>
        {manageable && <section className="dashboard-panel dashboard-message" aria-label="Attention required">
          <h2 className="font-semibold mb-2">Attention required</h2>
          <p>{overviewData.stats.unlinked ? `${overviewData.stats.unlinked} active students have no linked portal account.` : 'All active students have linked accounts.'}</p>
          {!!overviewData.stats.unlinked && <a href="#student-directory" className="text-link">Review student records</a>}
        </section>}
      </div>
      <details className="dashboard-panel dashboard-message"><summary className="cursor-pointer font-semibold">Student analytics</summary>
        <div className="grid gap-4 mt-3 lg:grid-cols-2">{Object.entries(overviewData.distribution).map(([name, items]) => {
          const peak = Math.max(1, ...items.map((item) => item.count))
          return <section key={name} aria-label={name}><h3 className="font-semibold">{name}</h3>
            {items.length ? <ul className="dashboard-role-list">{items.map((item) => <li key={item.label}>
              <div><span className="capitalize">{item.label}</span><strong>{item.count.toLocaleString()}</strong></div>
              <div className="dashboard-role-track" aria-hidden="true"><span style={{ width: `${item.count / peak * 100}%` }} /></div>
            </li>)}</ul> : <p>No records to display.</p>}
          </section>
        })}</div>
      </details>
    </> : <StudentLoad error={overview.error} reload={overview.reload} label="student analytics" />}
    <section className="dashboard-panel" id="student-directory" aria-labelledby="directory-heading">
      <header className="dashboard-panel-header"><h2 id="directory-heading">Student directory</h2>
        <div className="flex flex-wrap gap-2">
          {manageable && can(permissions, 'students:create') && can(permissions, 'students:enroll') && <Link className="btn btn-sm btn-primary" to={`${studentBase}/admit`}>Admit student</Link>}
          {manageable && can(permissions, 'students:import') && can(permissions, 'students:create') && can(permissions, 'students:enroll') &&
            <button className="btn btn-sm btn-outline" onClick={() => setImportOpen(true)}>Import CSV</button>}
          {mayArchive && targets.length > 0 && <button className="btn btn-sm btn-outline" type="button" onClick={() => setArchiveOpen(true)}>
            Archive selected ({targets.length})</button>}
          {manageable && can(permissions, 'students:export') &&
            <button className="btn btn-sm btn-outline" onClick={() => {
              setExportError('')
              void downloadStudentCsv('export', 'students.csv').catch((cause: Error) => setExportError(cause.message))
            }}>Export CSV</button>}
        </div>
      </header>
      {notice && <p role="status" className="student-notice">{notice}</p>}
      {exportError && <p className="form-error dashboard-message" role="alert">{exportError}</p>}
      <form className="dashboard-message grid gap-3" onSubmit={applyFilters}>
        <div className="dashboard-member-filters">
          <label>Search <input className="input input-sm" name="q" type="search" maxLength={120}
            placeholder={personal ? 'Name, email, or number' : 'Name or number'} /></label>
          <label>Status <select name="status" className="select select-sm capitalize"><option value="">All</option>
            {studentStatus.map((status) => <option key={status}>{status}</option>)}</select></label>
          <label>Semester <input className="input input-sm max-w-24" name="semester" type="number" min={1} max={24} /></label>
          <label>Sort <select name="sort" className="select select-sm"><option value="name">Name</option><option value="registration">Registration</option><option value="admission">Admission date</option></select></label>
          <label>Order <select name="direction" className="select select-sm"><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
          <button className="btn btn-sm btn-outline">Apply filters</button>
        </div>
        <details><summary className="cursor-pointer">Academic filters</summary><div className="settings-grid mt-3">
          {refFilters.map(([key, kind, label]) => <StudentChoices key={key} kind={kind} label={label} value={refs[key] ?? ''}
            onChange={(value) => setRefs({ ...refs, [key]: value })} />)}
        </div></details>
        <details><summary className="cursor-pointer">Table columns</summary><div className="flex flex-wrap gap-3 mt-3">
          {columnList.filter((column) => personal || column !== 'Email').map((column) => <label key={column} className="flex gap-2 items-center">
            <input className="checkbox checkbox-sm" type="checkbox" checked={!hidden.includes(column)} onChange={(event) =>
              setHidden(event.currentTarget.checked ? hidden.filter((item) => item !== column) : [...hidden, column])} />{column}
          </label>)}
        </div></details>
      </form>
      {!data ? <StudentLoad error={directory.error} reload={directory.reload} label="student directory" />
        : data.items.length ? <div className="member-table-scroll" role="region" aria-label="Student directory table" tabIndex={0}>
          <table className="dashboard-member-table"><thead><tr>{mayArchive && <th scope="col">Select</th>}<th scope="col">Student</th>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
            <tbody>{data.items.map((item) => <tr key={item.id}>{mayArchive && <td>{['withdrawn', 'graduated'].includes(item.status) &&
              <input type="checkbox" className="checkbox checkbox-sm" aria-label={'Select ' + item.name} checked={selected.includes(item.id)}
                onChange={(event) => setSelected(event.currentTarget.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))} />}</td>}
              <td><StudentName item={item} /></td>
              {columns.map((column) => <td key={column}>{columnValue(item, column)}</td>)}</tr>)}</tbody>
          </table>
        </div> : <p className="dashboard-message" role="status">No students match these filters.</p>}
      {data && <footer className="dashboard-panel-header"><span role="status">{data.total} matching students</span><div className="flex gap-2">
        <button className="btn btn-sm" disabled={page <= 1} onClick={() => { setSelected([]); setQuery({ ...query, page: String(page - 1) }) }}>Previous</button>
        <button className="btn btn-sm" disabled={page * 20 >= data.total || page >= 10000} onClick={() => { setSelected([]); setQuery({ ...query, page: String(page + 1) }) }}>Next</button>
      </div></footer>}
    </section>
    {archiveOpen && <ArchiveDialog targets={targets} onClose={() => setArchiveOpen(false)} onSaved={(count) => {
      setNotice(count + ' student records archived.')
      setSelected([])
      setArchiveOpen(false)
      directory.reload()
      overview.reload()
    }} />}
    {importOpen && <CsvImportDialog onClose={() => setImportOpen(false)} onImported={() => { directory.reload(); overview.reload() }} />}
  </div>
}

export function CsvImportDialog({ onClose, onImported, resource = 'students' }: {
  onClose: () => void; onImported: () => void; resource?: 'students' | 'faculty' | 'resources'
}) {
  const [csv, setCsv] = useState('')
  const [summary, setSummary] = useState<ReturnType<typeof importSchema.parse>>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)

  async function submit(preview: boolean) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const result = importSchema.parse(await workspaceRequest(`${resource}/import?preview=${preview}`, { method: 'POST', body: JSON.stringify({ csv }) }))
      setSummary(result)
      if (result.imported && !result.alreadyImported) onImported()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The CSV could not be processed.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return <StudentDialog title={resource === 'resources' ? 'Import rooms' : resource === 'faculty' ? 'Import faculty' : 'Import students'} onClose={onClose}>
    <div className="grid gap-4">
      <p>Import up to 100 records. If any row fails, the file saves no records.</p>
      <button className="btn btn-sm btn-outline w-fit" onClick={() =>
        void downloadStudentCsv('import-template', `${resource}-import-template.csv`, resource).catch((cause: Error) => setError(cause.message))}>Download CSV template</button>
      <label>CSV file<input className="file-input w-full" type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        setCsv('')
        setSummary(undefined)
        setError('')
        if (!file) return
        if (file.size > 128_000) { setError('Choose a CSV file smaller than 128 KB.'); return }
        void file.text().then(setCsv).catch(() => setError('The selected file could not be read.'))
      }} /></label>
      {error && <p role="alert" className="form-error">{error}</p>}
      {summary && <div role="status">
        {summary.alreadyImported ? <p>This file was already imported.</p> : summary.imported ? <p>Imported {summary.imported} records.</p>
          : summary.errors.length ? <><p>Correct {summary.errors.length} rows and preview again.</p><ul>{summary.errors.map((item) =>
            <li key={item.row}>Row {item.row} · {item.message}</li>)}</ul></> : <p>{summary.rows} rows passed validation. Confirm to import these records.</p>}
      </div>}
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-outline" type="button" disabled={!csv || busy} onClick={() => void submit(true)}>{busy ? 'Processing…' : 'Preview import'}</button>
        <button className="btn btn-primary" type="button" disabled={!summary || !!summary.imported || summary.errors.length > 0 || busy} onClick={() => void submit(false)}>Confirm import</button>
        <button className="btn" type="button" onClick={onClose}>Close</button>
      </div>
    </div>
  </StudentDialog>
}

function ArchiveDialog({ targets, onClose, onSaved }: {
  targets: ListItem[]; onClose: () => void; onSaved: (count: number) => void
}) {
  const [effectiveOn, setEffective] = useState(localDate)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  async function archive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const result = z.object({ archived: z.number() }).parse(await changeStudent('bulk-archive', 'POST', {
        effectiveOn, students: targets.map(({ id, version }) => ({ id, version })),
      }))
      onSaved(result.archived)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The selected students could not be archived.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return <StudentDialog title="Archive selected students?" onClose={onClose}>
    <form className="grid gap-3" onSubmit={(event) => void archive(event)}>
      <p>Archive {targets.length} student records. Enrollment history will remain available.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <label>Effective date<input className="input" type="date" required value={effectiveOn} onChange={(event) => setEffective(event.currentTarget.value)} /></label>
      <div className="flex flex-wrap gap-2"><button className="btn btn-primary" disabled={busy || !targets.length}>{busy ? 'Archiving…' : 'Confirm archive'}</button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button></div>
    </form>
  </StudentDialog>
}
