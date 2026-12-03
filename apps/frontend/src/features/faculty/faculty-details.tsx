import { useState } from 'react'
import { Link } from 'react-router'
import { can } from '../auth/permissions'
import { workspaceRequest } from '../dashboard/roles.api'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { localDate } from '../students/student-data'
import { PortalCalendar } from '../students/student-details'
import { StudentDialog, StudentLoad } from '../students/student-fields'
import { base, detail, mutate, path, profile, roster, type Detail, type Scope } from './faculty-data'
import { AvailabilityFields, FacultyChoice, FacultyForm, ProfileFields } from './faculty-forms'

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const labels = {
  edit: 'Edit faculty profile', transfer: 'Transfer department', inactive: 'Deactivate faculty',
  active: 'Reactivate faculty', archived: 'Archive faculty', availability: 'Edit availability',
  link: 'Link faculty account', unlink: 'Unlink faculty account', invite: 'Send activation invitation',
} as const
type Mode = keyof typeof labels
const hours = (minutes: number) => `${Math.floor(minutes / 60)} h ${minutes % 60} min`

export function FacultyDetails({ institutionId, permissions, id, portal = false }: Scope & { id?: string; portal?: boolean }) {
  const [page, setPage] = useState(1)
  const [mode, setMode] = useState<Mode>()
  const [selected, setSelected] = useState<{ id: number; name: string; group: boolean }>()
  const [notice, setNotice] = useState('')
  const { data, error, reload } = useWorkspaceData(`${portal ? 'faculty-portal' : path(id)}?page=${page}`, detail)
  if (!data) return <StudentLoad error={error} reload={reload} label="faculty profile" />
  if (data.institutionId !== institutionId) return <p role="alert">The institution changed. Reload the workspace.</p>
  const person = data.faculty
  const admin = !portal && can(permissions, 'faculty:read')
  const mutable = admin && person.status !== 'archived'
  const access = mutable && can(permissions, 'faculty:accounts_manage') && !!person.profile
  const changeDepartment = mutable && can(permissions, 'faculty:assign_departments')
  const changeAvailability = !!person.profile && (portal || mutable && can(permissions, 'faculty:availability_manage'))
  const canTeach = mutable && can(permissions, 'faculty:teaching_manage')
  const today = localDate()

  function finish(message: string) { setMode(undefined); setSelected(undefined); setNotice(message); setPage(1); reload() }
  return <div className="grid min-w-0 gap-4">
    <section className="dashboard-panel dashboard-message grid gap-3">
      {!portal && <Link className="text-link w-fit" to={base}>Back to faculty</Link>}
      {notice && <p className="student-notice" role="status">{notice}</p>}
      <h2 className="font-semibold text-xl break-words">{portal ? `Welcome, ${person.name}` : person.name}</h2>
      <dl className="settings-grid">
        <div><dt>Employee number</dt><dd>{person.employeeNumber}</dd></div>
        <div><dt>Department</dt><dd>{person.department}</dd></div>
        <div><dt>Designation</dt><dd>{person.designation}</dd></div>
        <div><dt>Employment type</dt><dd>{person.employmentType}</dd></div>
        <div><dt>Joining date</dt><dd>{person.joinedOn}</dd></div>
        <div><dt>Status</dt><dd className="capitalize">{person.status}</dd></div>
      </dl>
      {person.isHead && <p>Head of Department. Manage appointments in Department Management.</p>}
      {mutable && <div className="flex flex-wrap gap-2">
        {person.profile && can(permissions, 'faculty:update') && <button className="btn btn-sm btn-outline" onClick={() => setMode('edit')}>{labels.edit}</button>}
        {changeDepartment && <><button className="btn btn-sm btn-outline" onClick={() => setMode('transfer')}>{labels.transfer}</button>
          <button className="btn btn-sm btn-outline" onClick={() => setMode(person.status === 'active' ? 'inactive' : 'active')}>
            {labels[person.status === 'active' ? 'inactive' : 'active']}</button></>}
        {person.status === 'inactive' && can(permissions, 'faculty:archive') && <button className="btn btn-sm btn-outline" onClick={() => setMode('archived')}>{labels.archived}</button>}
      </div>}
    </section>
    {person.profile && <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Contact and employment information">
      <h2 className="font-semibold">Contact and employment information</h2>
      <dl className="settings-grid">
        <div><dt>Email</dt><dd className="break-all">{person.profile.email}</dd></div><div><dt>Phone</dt><dd>{person.profile.phone || '—'}</dd></div>
        <div><dt>Qualification</dt><dd className="break-words">{person.profile.qualification || '—'}</dd></div>
        <div><dt>Experience</dt><dd>{person.profile.experienceMonths} months</dd></div>
        <div><dt>Weekly teaching limit</dt><dd>{hours(person.profile.workloadMinutes)}</dd></div>
      </dl>
    </section>}
    <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Department history">
      <h2 className="font-semibold">Department history</h2>
      {data.history.length ? <ul>{data.history.map((entry, index) => <li key={index}>{entry.department} · {entry.startsOn} to {entry.endsOn ?? 'Present'}</li>)}</ul>
        : <p>No department history is visible.</p>}
    </section>
    <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Teaching and weekly workload">
      <h2 className="font-semibold">Teaching and weekly workload</h2>
      {data.workload.length > 0 && <ul className="grid gap-2">{data.workload.map((row) => <li key={row.termStart}>
        Term starting {row.termStart} · {hours(row.weeklyMinutes)} per week{row.limit !== null && ` of ${hours(row.limit)}`}
        {row.limit !== null && row.weeklyMinutes > row.limit && <strong className="text-amber-800"> · Over workload limit</strong>}
      </li>)}</ul>}
      {data.assignments.length ? <div className="member-table-scroll" role="region" aria-label="Teaching assignments table" tabIndex={0}>
        <table className="dashboard-member-table"><thead><tr><th scope="col">Subject and group</th><th scope="col">Term</th>
          <th scope="col">Weekly workload</th><th scope="col">Status</th>{(portal || canTeach) && <th scope="col">Actions</th>}</tr></thead>
          <tbody>{data.assignments.map((row) => <tr key={row.assignmentId}><td>{row.subject}<br /><small>{row.batch} · {row.section} · Semester {row.semester}</small></td>
            <td>{row.year} · {row.term}</td><td>{hours(row.weeklyMinutes)}</td><td>{row.endedAt ? 'Ended' : 'Open'}</td>
            {(portal || canTeach) && <td>{!row.endedAt && (canTeach || (row.termStart <= today && today <= row.termEnd)) &&
              <button type="button" className="btn btn-xs btn-outline" onClick={() => setSelected({ id: row.assignmentId, name: row.subject, group: portal })}>
                {portal ? 'View student group' : 'End assignment'}</button>}</td>}
          </tr>)}</tbody></table></div> : <p>No teaching assignments.</p>}
      {data.assignmentTotal > 20 && <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous assignments</button>
        <button type="button" className="btn btn-sm" disabled={page * 20 >= data.assignmentTotal} onClick={() => setPage(page + 1)}>Next assignments</button>
      </div>}
    </section>
    {person.profile && <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Availability windows">
      <h2 className="font-semibold">Availability windows</h2>
      {person.availability.length ? <ul>{person.availability.map((row, index) => <li key={index}>
        {row.weekday === null ? row.date : weekdays[row.weekday]} · {row.start.slice(0, 5)}–{row.end.slice(0, 5)} · {row.kind}
      </li>)}</ul> : <p>No availability windows recorded.</p>}
      {changeAvailability && <button className="btn btn-sm btn-outline w-fit" onClick={() => setMode('availability')}>{labels.availability}</button>}
    </section>}
    {person.profile && <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Faculty account">
      <h2 className="font-semibold">Faculty account</h2>
      <p>{person.account ? person.account.archived ? 'Archived membership' : person.account.suspended ? 'Suspended membership' : 'Linked membership' : 'No linked account.'}</p>
      <div className="flex flex-wrap gap-2">
        {portal && <Link className="text-link" to="/forgot-password">Reset your password</Link>}
        {access && <button className="btn btn-sm btn-outline" onClick={() => setMode(person.account ? 'unlink' : 'link')}>{labels[person.account ? 'unlink' : 'link']}</button>}
        {access && !person.account && person.status === 'active' && can(permissions, 'members:invite') &&
          <button className="btn btn-sm btn-outline" onClick={() => setMode('invite')}>{labels.invite}</button>}
        {admin && person.account && can(permissions, 'members:read') &&
          <Link className="text-link" to={`/workspace/members/${person.account.id}`}>Manage membership</Link>}
      </div>
    </section>}
    {portal && <PortalCalendar institutionId={institutionId} resource="faculty-portal" />}
    {mode && <DetailsDialog mode={mode} person={person} portal={portal} cancel={() => setMode(undefined)}
      done={() => finish(mode === 'invite' ? 'Activation invitation sent.' : 'Faculty record updated.')} />}
    {selected?.group && <StudentGroup id={selected.id} title={selected.name} close={() => setSelected(undefined)} />}
    {selected && !selected.group && <FacultyForm title="End this teaching assignment?" action="End assignment" cancel={() => setSelected(undefined)}
      submit={() => mutate(`assignments/${selected.id}/end`, 'POST')} done={() => finish('Teaching assignment ended.')}>
      <p>{selected.name} will remain in teaching history. Access to the student group ends immediately.</p>
    </FacultyForm>}
  </div>
}

function DetailsDialog({ mode, person, portal, done, cancel }: {
  mode: Mode; person: Detail['faculty']; portal: boolean; done: () => void; cancel: () => void
}) {
  const [draft, setDraft] = useState(person.profile)
  const [windows, setWindows] = useState(person.availability)
  const [department, setDepartment] = useState('')
  const [effective, setEffective] = useState(localDate)
  const status = mode === 'active' || mode === 'inactive' || mode === 'archived'
  const endpoint = String(person.id)
  async function submit() {
    if (mode === 'edit') return mutate(endpoint, 'PUT', { version: person.version, profile: profile.parse(draft) })
    if (mode === 'availability') return workspaceRequest(portal ? 'faculty-portal/availability' : path(`${endpoint}/availability`), {
      method: 'PUT', body: JSON.stringify({ version: person.version, windows }),
    })
    if (mode === 'invite') return mutate(`${endpoint}/invite`, 'POST')
    if (mode === 'link' || mode === 'unlink') return mutate(`${endpoint}/account?unlink=${mode === 'unlink'}`, 'PUT', { version: person.version })
    return mutate(`${endpoint}/movement`, 'POST', {
      version: person.version, effectiveOn: effective, ...(status ? { status: mode } : { departmentId: Number(department) }),
    })
  }
  return <FacultyForm title={labels[mode]} action={status || mode === 'unlink' || mode === 'invite' ? 'Confirm action' : 'Save'} submit={submit} done={done} cancel={cancel}>
    {mode === 'edit' && draft && <ProfileFields value={draft} change={setDraft} />}
    {mode === 'availability' && <AvailabilityFields rows={windows} change={setWindows} />}
    {mode === 'transfer' && <FacultyChoice kind="departments" label="New department" value={department} onChange={setDepartment} required />}
    {(status || mode === 'transfer') && <label>Effective date<input className="input" type="date" required value={effective} onChange={(event) => setEffective(event.currentTarget.value)} /></label>}
    {(mode === 'link' || mode === 'invite') && <p className="break-all">Use the institutional email {person.profile?.email}.</p>}
    {mode === 'unlink' && <p>The linked account will lose access to this Faculty Portal profile.</p>}
  </FacultyForm>
}

function StudentGroup({ id, title, close }: { id: number; title: string; close: () => void }) {
  const [page, setPage] = useState(1)
  const { data, error, reload } = useWorkspaceData(`faculty-portal/groups/${id}?page=${page}`, roster)
  return <StudentDialog title={`Student group · ${title}`} onClose={close}>
    <div className="grid gap-3">
      {!data ? <StudentLoad error={error} reload={reload} label="student group" /> : data.items.length ? <ul>
        {data.items.map((row) => <li key={row.rollNumber}>{row.name} · Roll {row.rollNumber}</li>)}</ul> : <p>No active students in this group.</p>}
      {data && data.total > 20 && <div className="flex gap-2">
        <button className="btn btn-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="btn btn-sm" disabled={page * 20 >= data.total} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
      <button className="btn btn-sm w-fit" onClick={close}>Close</button>
    </div>
  </StudentDialog>
}
