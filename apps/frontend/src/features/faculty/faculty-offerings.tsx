import { useState } from 'react'
import { Link } from 'react-router'
import { z } from 'zod'
import { can } from '../auth/permissions'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { StudentLoad } from '../students/student-fields'
import { base, directory, mutate, offerings, path, type Scope } from './faculty-data'
import { FacultyChoice, FacultyForm } from './faculty-forms'

type Offering = z.infer<typeof offerings>['items'][number]

export function FacultyOfferings({ institutionId, permissions }: Scope) {
  const [search, setSearch] = useState({ q: '', term: '', page: 1 })
  const [create, setCreate] = useState(false)
  const [selected, setSelected] = useState<{ row: Offering; archive: boolean }>()
  const [notice, setNotice] = useState('')
  const query = new URLSearchParams({ q: search.q, page: String(search.page), ...(search.term ? { term: search.term } : {}) })
  const { data, error, reload } = useWorkspaceData(path(`offerings?${query}`), offerings)
  const manages = can(permissions, 'faculty:read') && can(permissions, 'faculty:teaching_manage')
  if (data && data.institutionId !== institutionId) return <p role="alert">The institution changed. Reload the workspace.</p>
  return <section className="dashboard-panel dashboard-message grid min-w-0 gap-4" aria-label="Teaching offerings">
    <Link className="text-link w-fit" to={base}>Back to faculty</Link>
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold">Term teaching offerings</h2>
      {manages && <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreate(true)}>Create offering</button>}
    </div>
    {notice && <p role="status" className="student-notice">{notice}</p>}
    <form className="dashboard-member-filters" onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      setSearch({ q: String(form.get('q')).trim(), term: String(form.get('term')), page: 1 })
    }}>
      <label>Search <input className="input input-sm" name="q" type="search" maxLength={120} placeholder="Subject or section" /></label>
      <label>Term start <input className="input input-sm" type="date" name="term" /></label>
      <button className="btn btn-sm btn-outline">Apply filters</button>
    </form>
    {!data ? <StudentLoad error={error} reload={reload} label="teaching offerings" /> : !data.items.length ? <p>No offerings match these filters.</p>
      : <div className="member-table-scroll" role="region" aria-label="Teaching offerings table" tabIndex={0}>
        <table className="dashboard-member-table"><thead><tr><th scope="col">Subject</th><th scope="col">Academic group</th>
          <th scope="col">Term</th><th scope="col">Assignments</th>{manages && <th scope="col">Actions</th>}</tr></thead>
          <tbody>{data.items.map((row) => <tr key={row.id}><td>{row.subject}<br /><small>{row.subjectCode}</small></td>
            <td>{row.program} · {row.batch}<br /><small>{row.section} · Semester {row.semester}</small></td>
            <td>{row.year} · {row.term}</td><td>{row.archived ? 'Archived' : row.assigned}</td>
            {manages && <td>{!row.archived && <div className="flex gap-2">
              <button type="button" className="btn btn-xs btn-outline" onClick={() => setSelected({ row, archive: false })}>Assign faculty</button>
              {!row.assigned && <button type="button" className="btn btn-xs" onClick={() => setSelected({ row, archive: true })}>Archive offering</button>}
            </div>}</td>}
          </tr>)}</tbody>
        </table>
      </div>}
    {data && <div className="flex flex-wrap justify-between gap-2"><span>{data.total} offerings</span><div className="flex gap-2">
      <button type="button" className="btn btn-sm" disabled={search.page === 1} onClick={() => setSearch({ ...search, page: search.page - 1 })}>Previous</button>
      <button type="button" className="btn btn-sm" disabled={search.page * 20 >= data.total || search.page >= 10000}
        onClick={() => setSearch({ ...search, page: search.page + 1 })}>Next</button></div>
    </div>}
    {create && <OfferingDialog cancel={() => setCreate(false)} done={() => { setCreate(false); setNotice('Teaching offering created.'); reload() }} />}
    {selected?.archive && <FacultyForm title="Archive this teaching offering?" action="Confirm archive" cancel={() => setSelected(undefined)}
      submit={() => mutate(`offerings/${selected.row.id}/archive`, 'POST')} done={() => { setSelected(undefined); setNotice('Teaching offering archived.'); reload() }}>
      <p>{selected.row.subject} · {selected.row.section} · {selected.row.term}</p>
    </FacultyForm>}
    {selected && !selected.archive && <AssignmentDialog offering={selected.row} cancel={() => setSelected(undefined)}
      done={(overloaded) => { setSelected(undefined); setNotice(overloaded ? 'Assignment saved. This faculty member exceeds the term workload limit.' : 'Teaching assignment saved.'); reload() }} />}
  </section>
}

function OfferingDialog({ cancel, done }: { cancel: () => void; done: () => void }) {
  const [subject, setSubject] = useState('')
  const [section, setSection] = useState('')
  const [semester, setSemester] = useState(1)
  const [term, setTerm] = useState('')
  return <FacultyForm title="Create a teaching offering" cancel={cancel} done={done} submit={() =>
    mutate('offerings', 'POST', { subjectId: Number(subject), sectionId: Number(section), semester, termStart: term })}>
    <div className="settings-grid">
      <FacultyChoice kind="subjects" label="Subject" value={subject} onChange={setSubject} required />
      <FacultyChoice kind="sections" label="Section and batch" value={section} onChange={setSection} required />
      <FacultyChoice kind="terms" label="Academic term" value={term} onChange={setTerm} required />
      <label>Semester<input className="input" type="number" min={1} max={24} required value={semester || ''} onChange={(event) => setSemester(Number(event.currentTarget.value))} /></label>
    </div>
  </FacultyForm>
}

function AssignmentDialog({ offering, done, cancel }: { offering: Offering; done: (overloaded: boolean) => void; cancel: () => void }) {
  const [filter, setFilter] = useState({ q: '', page: 1 })
  const [search, setSearch] = useState('')
  const [choice, setChoice] = useState<{ id: string; name: string }>({ id: '', name: '' })
  const [minutes, setMinutes] = useState(60)
  const params = new URLSearchParams({ q: filter.q, page: String(filter.page), department: String(offering.departmentId), status: 'active' })
  const { data, error, reload } = useWorkspaceData(`faculty?${params}`, directory)
  return <FacultyForm title="Assign faculty" cancel={cancel} done={(result) => done(z.object({ overloaded: z.boolean() }).parse(result).overloaded)}
    submit={() => mutate(`offerings/${offering.id}/assignments`, 'POST', { facultyId: Number(choice.id), weeklyMinutes: minutes })}>
    <p>{offering.subject} · {offering.section} · {offering.term}</p>
    <div className="flex flex-wrap gap-2"><label>Search faculty<input className="input input-sm" type="search" maxLength={120} value={search}
      onChange={(event) => setSearch(event.currentTarget.value)} /></label>
      <button className="btn btn-sm self-end" type="button" onClick={() => setFilter({ q: search.trim(), page: 1 })}>Find faculty</button></div>
    {!data && <StudentLoad error={error} reload={reload} label="eligible faculty" />}
    <label>Faculty member<select className="select w-full" value={choice.id} required onChange={(event) => setChoice({
      id: event.currentTarget.value, name: event.currentTarget.selectedOptions[0]?.textContent ?? '',
    })}><option value="">Choose faculty</option>
      {!!choice.id && !data?.items.some((item) => String(item.id) === choice.id) && <option value={choice.id}>{choice.name}</option>}
      {data?.items.map((item) => <option value={item.id} key={item.id}>{item.name} · {item.employeeNumber}</option>)}</select></label>
    {!!data && data.total > 20 && <div className="flex gap-2">
      <button type="button" className="btn btn-xs" disabled={filter.page <= 1} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>Previous faculty</button>
      <button type="button" className="btn btn-xs" disabled={filter.page * 20 >= data.total} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>Next faculty</button>
    </div>}
    <label>Weekly teaching minutes<input className="input" type="number" min={15} max={2400} step={15} value={minutes || ''}
      onChange={(event) => setMinutes(Number(event.currentTarget.value))} required /></label>
  </FacultyForm>
}
