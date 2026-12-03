import { useRef, useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router'
import { can } from '../auth/permissions'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import {
  blankPlacement, changeStudent, detailSchema, localDate, placement, portalCalendar, profile, studentBase, studentPath,
  type Detail,
} from './student-data'
import { GuardianFields, PlacementFields, StudentDialog, StudentLoad, StudentProfileFields } from './student-fields'

type Scope = { institutionId: number; permissions: readonly string[] }
type Mode = 'edit' | 'promote' | 'transfer' | 'leave' | 'resume' | 'deactivate' | 'withdraw' | 'complete' | 'graduate' | 'archive' | 'link' | 'unlink' | 'invite'

const labels: Record<Mode, string> = {
  edit: 'Edit student profile', promote: 'Advance semester', transfer: 'Transfer student', leave: 'Start academic leave',
  resume: 'Resume enrollment', deactivate: 'Deactivate enrollment', withdraw: 'Withdraw student',
  complete: 'Complete program', graduate: 'Mark graduated', archive: 'Archive student',
  link: 'Link existing account', unlink: 'Unlink account', invite: 'Send activation invitation',
}
const actions = [
  ['promote', 'students:promote', ['active']], ['transfer', 'students:transfer', ['active']],
  ['leave', 'students:enroll', ['active']], ['deactivate', 'students:enroll', ['active']],
  ['resume', 'students:enroll', ['inactive', 'leave']], ['withdraw', 'students:enroll', ['active', 'inactive', 'leave']],
  ['complete', 'students:enroll', ['active']], ['graduate', 'students:enroll', ['completed']],
  ['archive', 'students:archive', ['withdrawn', 'graduated']],
] as const satisfies readonly (readonly [Mode, string, readonly string[]])[]

export function StudentDetails({ id, institutionId, permissions, portal = false }: Scope & { id?: string; portal?: boolean }) {
  const [page, setPage] = useState(1)
  const [mode, setMode] = useState<Mode>()
  const location = useLocation()
  const admitted = (location.state as { admitted?: boolean } | null)?.admitted === true
  const [notice, setNotice] = useState(admitted ? 'Student admitted successfully.' : '')
  const endpoint = portal ? 'student-portal' : studentPath(id)
  const { data, error, reload } = useWorkspaceData(`${endpoint}?page=${page}`, detailSchema)

  if (!data) return <StudentLoad error={error} reload={reload} label="student record" />
  if (data.institutionId !== institutionId) return <p role="alert">The active institution changed. Reload the workspace.</p>
  const student = data.student
  const managed = !portal && can(permissions, 'students:read') && student.status !== 'archived'
  const mayLink = managed && !!student.profile && can(permissions, 'students:accounts_manage')
  const current = page === 1 ? data.history[0] : undefined
  const available = actions.filter(([, permission, statuses]) =>
    managed && can(permissions, permission) && (statuses as readonly string[]).includes(student.status))
  return <div className="grid gap-4 min-w-0">
    <section className="dashboard-panel dashboard-message grid gap-3" aria-labelledby="student-detail-title">
      {!portal && <Link className="text-link w-fit" to={studentBase}>Back to student directory</Link>}
      {notice && <p role="status" className="student-notice">{notice}</p>}
      <h2 className="text-xl font-semibold break-words" id="student-detail-title">{portal ? `Welcome, ${student.name}` : student.name}</h2>
      <dl className="settings-grid">
        <div><dt>Student identifier</dt><dd>{student.studentNumber}</dd></div>
        <div><dt>Registration number</dt><dd>{student.registrationNumber}</dd></div>
        {student.admissionNumber && <div><dt>Admission number</dt><dd>{student.admissionNumber}</dd></div>}
        <div><dt>Student status</dt><dd className="capitalize">{student.status}</dd></div>
        <div><dt>Admitted on</dt><dd>{student.admittedOn}</dd></div>
        <div><dt>Department and program</dt><dd>{student.department} · {student.program}</dd></div>
        <div><dt>Batch and section</dt><dd>{student.batch} · {student.section}</dd></div>
        <div><dt>Semester and roll number</dt><dd>{student.semester} · {student.rollNumber}</dd></div>
        {current && <>
          <div><dt>Curriculum revision</dt><dd>{current.curriculum} · {current.revision}</dd></div>
          <div><dt>Academic year and term</dt><dd>{current.academicYear} · {current.term}</dd></div>
        </>}
      </dl>
      {available.length > 0 && <details><summary className="cursor-pointer font-semibold">Enrollment actions</summary>
        <div className="flex flex-wrap gap-2 mt-3">{available.map(([action]) =>
          <button type="button" key={action} className="btn btn-sm btn-outline" onClick={() => setMode(action)}>{labels[action]}</button>)}</div>
      </details>}
    </section>
    {student.profile && <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Personal and guardian information">
      <h2 className="font-semibold">Personal and guardian information</h2>
      <dl className="settings-grid">
        <div><dt>Email</dt><dd className="break-all">{student.profile.email}</dd></div>
        <div><dt>Phone</dt><dd>{student.profile.phone || '—'}</dd></div>
        <div><dt>Address</dt><dd className="break-words">{student.profile.address || '—'}</dd></div>
      </dl>
      {student.profile.guardians.length > 0 && <ul className="grid gap-2">{student.profile.guardians.map((person, index) =>
        <li key={index}><strong>{person.name}</strong> · {person.relationship}{person.emergency && ' · Emergency contact'}
          {[person.email, person.phone].filter(Boolean).map((item) => <span className="block break-all" key={item}>{item}</span>)}
          <small>{person.contactAllowed ? 'Institution may contact' : 'Contact permission unspecified'}</small>
        </li>)}</ul>}
      {managed && can(permissions, 'students:update') && can(permissions, 'students:personal_read') &&
        <button className="btn btn-sm btn-outline w-fit" type="button" onClick={() => setMode('edit')}>{labels.edit}</button>}
    </section>}
    <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Enrollment history">
      <h2 className="font-semibold">Enrollment history</h2>
      {data.history.length ? <ol className="grid gap-3">{data.history.map((row, index) =>
        <li key={index} className="settings-block">
          <strong>{row.program} · {row.section} · {row.semesterName}</strong>
          <span>{row.academicYear} · {row.term} · {row.curriculum} revision {row.revision}</span>
          <span>{row.startsOn} to {row.endsOn ?? 'Present'} · Roll {row.rollNumber}</span>
        </li>)}</ol> : <p>No enrollment history is visible.</p>}
      {data.historyTotal > 20 && <div className="flex gap-2">
        <button className="btn btn-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous enrollments</button>
        <button className="btn btn-sm" disabled={page * 20 >= data.historyTotal} onClick={() => setPage(page + 1)}>Next enrollments</button>
      </div>}
    </section>
    {student.profile && <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Student account">
      <h2 className="font-semibold">Student account</h2>
      {student.account ? <p className="break-all">{student.account.email} · {student.account.archived ? 'Archived' : student.account.suspended ? 'Suspended' : 'Active membership'}</p>
        : <p>No account is linked.</p>}
      {portal ? <Link className="text-link w-fit" to="/forgot-password">Reset your password</Link> : <div className="flex flex-wrap gap-2">
        {mayLink && <button type="button" className="btn btn-sm btn-outline" onClick={() => setMode(student.account ? 'unlink' : 'link')}>
          {labels[student.account ? 'unlink' : 'link']}</button>}
        {mayLink && !student.account && !['withdrawn', 'graduated'].includes(student.status) && can(permissions, 'members:invite') &&
          <button type="button" className="btn btn-sm btn-outline" onClick={() => setMode('invite')}>{labels.invite}</button>}
        {student.account && can(permissions, 'members:read') &&
          <Link className="btn btn-sm btn-ghost" to={`/workspace/members/${student.account.id}`}>Manage membership</Link>}
      </div>}
    </section>}
    {!portal && data.activity.length > 0 && <section className="dashboard-panel dashboard-message grid gap-2" aria-label="Student activity">
      <h2 className="font-semibold">Recent activity</h2>
      <ul>{data.activity.map((item, index) => <li key={index}><span className="capitalize">{item.action.replaceAll('_', ' ')}</span> · {item.effectiveOn}</li>)}</ul>
    </section>}
    {portal && <PortalCalendar institutionId={institutionId} />}
    {mode && <StudentMutation mode={mode} student={student} onClose={() => setMode(undefined)} onSaved={(message) => {
      setMode(undefined)
      setNotice(message)
      setPage(1)
      reload()
    }} />}
  </div>
}

function StudentMutation({ mode, student, onClose, onSaved }: {
  mode: Mode; student: Detail['student']; onClose: () => void; onSaved: (notice: string) => void
}) {
  const [person, setPerson] = useState(student.profile)
  const [effective, setEffective] = useState(localDate)
  const [assignment, setAssignment] = useState(() => ({
    ...blankPlacement(), semester: mode === 'promote' ? student.semester + 1 : student.semester, rollNumber: student.rollNumber,
  }))
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [error, setError] = useState('')
  const accountAction = mode === 'link' || mode === 'unlink' || mode === 'invite'
  const needsPlacement = mode === 'transfer' || mode === 'promote' || mode === 'resume'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    setError('')
    lock.current = true
    setBusy(true)
    try {
      if (mode === 'edit') await changeStudent(String(student.id), 'PUT', { version: student.version, profile: profile.parse(person) })
      else if (mode === 'invite') await changeStudent(`${student.id}/invite`, 'POST')
      else if (accountAction) await changeStudent(`${student.id}/account?unlink=${mode === 'unlink'}`, 'PUT', { version: student.version })
      else await changeStudent(`${student.id}/transition`, 'POST', {
        version: student.version, effectiveOn: effective, action: mode,
        placement: needsPlacement ? placement.parse({ ...assignment, effectiveOn: effective }) : null,
      })
      onSaved(mode === 'invite' ? 'Activation invitation sent.' : 'Student record updated.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The student record could not be updated.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return <StudentDialog title={labels[mode]} onClose={onClose}>
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      {error && <p className="form-error" role="alert">{error}</p>}
      <fieldset className="grid gap-4 min-w-0" disabled={busy}>
        {mode === 'edit' && person ? <><StudentProfileFields value={person} change={setPerson} /><GuardianFields value={person} change={setPerson} /></>
          : accountAction ? <p>{mode === 'unlink' ? 'This account will lose access to the student portal. The membership remains available.'
            : mode === 'invite' ? `Send an activation invitation to ${student.profile?.email}?`
              : `Link the institutional student account matching ${student.profile?.email}?`}</p>
            : <><p>{student.name} · {student.registrationNumber}</p>
              <label>Effective date<input className="input" required type="date" value={effective} onChange={(event) => setEffective(event.currentTarget.value)} /></label>
              {needsPlacement && <PlacementFields value={assignment} change={setAssignment} includeDate={false} />}
            </>}
        <div className="flex flex-wrap gap-2"><button className="btn btn-primary">{busy ? 'Saving…' : mode === 'edit' ? 'Save profile' : 'Confirm action'}</button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button></div>
      </fieldset>
    </form>
  </StudentDialog>
}

export function PortalCalendar({ institutionId, resource = 'student-portal' }: { institutionId: number; resource?: 'student-portal' | 'faculty-portal' }) {
  const [range, setRange] = useState(() => {
    const end = new Date()
    end.setDate(end.getDate() + 30)
    return { start: localDate(), end: localDate(end) }
  })
  const { data, error, reload } = useWorkspaceData(`${resource}/calendar?${new URLSearchParams(range)}`, portalCalendar)
  return <section className="dashboard-panel dashboard-message grid gap-3" aria-label="Academic calendar">
    <h2 className="font-semibold">Academic calendar</h2>
    <form className="dashboard-member-filters" onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      setRange({ start: String(form.get('start')), end: String(form.get('end')) })
    }}>
      <label>From <input className="input input-sm" name="start" required type="date" defaultValue={range.start} /></label>
      <label>Through <input className="input input-sm" name="end" required type="date" defaultValue={range.end} /></label>
      <button className="btn btn-sm">Apply dates</button>
    </form>
    {!data ? <StudentLoad error={error} reload={reload} label="academic calendar" />
      : data.institutionId !== institutionId ? <p role="alert">The active institution changed. Reload the workspace.</p>
        : data.items.length ? <ul className="grid gap-2">{data.items.map((item, index) =>
          <li key={index}><strong>{item.name}</strong> · {item.start}{item.end !== item.start ? ` to ${item.end}` : ''}</li>)}</ul>
          : <p>No academic events in this date range.</p>}
  </section>
}
