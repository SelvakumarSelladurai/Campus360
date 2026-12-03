import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { z } from 'zod'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { localDate } from '../students/student-data'
import { StudentChoices, StudentDialog, StudentLoad } from '../students/student-fields'
import { base, blank, mutate, options, path, profile, type Profile, type Window } from './faculty-data'

export function FacultyChoice(props: Omit<Parameters<typeof StudentChoices>[0], 'endpoint'>) {
  return <StudentChoices {...props} endpoint={path} />
}

export function FacultyForm({ title, children, submit, done, cancel, action = 'Save' }: {
  title?: string; children: ReactNode; submit: () => Promise<unknown>; done: (value: unknown) => void; cancel: () => void; action?: string
}) {
  const busy = useRef(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try { done(await submit()) } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The change could not be saved.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  const form = <form className="grid gap-4" onSubmit={(event) => void save(event)}>
    {error && <p className="form-error" role="alert">{error}</p>}
    <fieldset disabled={saving} className="grid min-w-0 gap-4">{children}
      <div className="flex flex-wrap gap-2"><button className="btn btn-primary">{saving ? 'Saving…' : action}</button>
        <button type="button" className="btn" onClick={cancel}>Cancel</button></div>
    </fieldset>
  </form>
  return title ? <StudentDialog title={title} onClose={cancel}>{form}</StudentDialog> : form
}

export function ProfileFields({ value, change, part = 'all' }: {
  value: Profile; change: (value: Profile) => void; part?: 'all' | 'identity' | 'employment'
}) {
  const { data, error, reload } = useWorkspaceData(path('options'), options)
  const text = (key: 'name' | 'email' | 'phone', label: string, type = 'text') =>
    <label>{label}<input required={key !== 'phone'} type={type} className="input" maxLength={key === 'email' ? 254 : key === 'phone' ? 35 : 160}
      value={value[key]} onChange={(event) => change({ ...value, [key]: event.currentTarget.value })} /></label>
  const option = (key: 'designation' | 'employmentType', label: string, values: string[]) =>
    <label>{label}<select className="select" required value={value[key]} onChange={(event) => change({ ...value, [key]: event.currentTarget.value })}>
      <option value="">Select an option</option>
      {!!value[key] && !values.includes(value[key]) && <option>{value[key]}</option>}
      {values.map((item) => <option key={item}>{item}</option>)}
    </select></label>
  return <div className="settings-grid">
    {part !== 'employment' && <>{text('name', 'Full name')}{text('email', 'Institutional email', 'email')}{text('phone', 'Phone', 'tel')}</>}
    {part !== 'identity' && <>
      {!data && <StudentLoad error={error} reload={reload} label="employment options" />}
      {option('designation', 'Designation', data?.designations ?? [])}
      {option('employmentType', 'Employment type', data?.employmentTypes ?? [])}
      <label>Qualification<textarea className="textarea" maxLength={1000} value={value.qualification} onChange={(event) => change({ ...value, qualification: event.currentTarget.value })} /></label>
      <label>Experience in months<input className="input" required type="number" min={0} max={960} value={value.experienceMonths}
        onChange={(event) => change({ ...value, experienceMonths: Number(event.currentTarget.value) })} /></label>
      <label>Weekly teaching limit in minutes<input className="input" required type="number" min={60} max={3600} value={value.workloadMinutes}
        onChange={(event) => change({ ...value, workloadMinutes: Number(event.currentTarget.value) })} /></label>
    </>}
  </div>
}

export function Onboarding() {
  const [step, setStep] = useState(0)
  const [person, setPerson] = useState(blank)
  const [department, setDepartment] = useState('')
  const [selectedName, setSelectedName] = useState('')
  const [joined, setJoined] = useState(localDate)
  const navigate = useNavigate()
  const headings = ['Identity and contact', 'Employment and department', 'Review onboarding']
  const heading = useRef<HTMLHeadingElement>(null)
  function move(next: number) {
    setStep(next)
    requestAnimationFrame(() => heading.current?.focus())
  }
  return <section className="dashboard-panel dashboard-message grid gap-4">
    <Link className="text-link w-fit" to={base}>Back to faculty</Link>
    <ol className="student-steps" aria-label="Onboarding steps">{headings.map((label, index) => <li key={label} aria-current={step === index ? 'step' : undefined}>{label}</li>)}</ol>
    <h2 className="font-semibold text-lg" ref={heading} tabIndex={-1}>{headings[step]}</h2>
    <FacultyForm action={step === 2 ? 'Confirm onboarding' : 'Continue'} cancel={() => step ? move(step - 1) : void navigate(base)}
      submit={async () => {
        if (step < 2) return null
        const result = await mutate('', 'POST', { profile: profile.parse(person), departmentId: Number(department), joiningDate: joined })
        return z.object({ id: z.number() }).parse(result)
      }}
      done={(value) => { if (step < 2) move(step + 1); else void navigate(`${base}/${z.object({ id: z.number() }).parse(value).id}`) }}>
      {step === 0 && <ProfileFields value={person} change={setPerson} part="identity" />}
      {step === 1 && <><ProfileFields value={person} change={setPerson} part="employment" />
        <div className="settings-grid"><FacultyChoice required kind="departments" label="Department" value={department}
          onChange={(key, name) => { setDepartment(key); setSelectedName(name ?? '') }} />
          <label>Joining date<input className="input" type="date" required value={joined} onChange={(event) => setJoined(event.currentTarget.value)} /></label></div></>}
      {step === 2 && <dl className="settings-grid">
        <div><dt>Name</dt><dd>{person.name}</dd></div><div><dt>Email</dt><dd className="break-all">{person.email}</dd></div>
        <div><dt>Department</dt><dd>{selectedName}</dd></div><div><dt>Joining date</dt><dd>{joined}</dd></div>
        <div><dt>Employment</dt><dd>{person.designation} · {person.employmentType}</dd></div>
      </dl>}
    </FacultyForm>
  </section>
}

export function AvailabilityFields({ rows, change }: { rows: Window[]; change: (rows: Window[]) => void }) {
  const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  return <fieldset className="settings-block">
    <legend>Availability windows</legend>
    <p className="text-sm">These local-time windows are recorded for future scheduling.</p>
    {rows.map((row, index) => {
      const set = (patch: Partial<Window>) => change(rows.map((old, i) => i === index ? { ...old, ...patch } : old))
      return <fieldset className="settings-block" key={index}><legend>Window {index + 1}</legend><div className="settings-grid">
        <label>Availability<select className="select" value={row.kind} onChange={(event) => set({ kind: event.currentTarget.value === 'available' ? 'available' : 'unavailable' })}>
          <option value="unavailable">Unavailable</option><option value="available">Available</option></select></label>
        <label>Repeat<select className="select" value={row.weekday === null ? 'date' : 'weekly'} onChange={(event) => {
          set(event.currentTarget.value === 'date' ? { weekday: null, date: localDate() } : { weekday: 0, date: null })
        }}><option value="weekly">Weekly</option><option value="date">Specific date</option></select></label>
        {row.weekday === null ? <label>Date<input className="input" type="date" required value={row.date ?? ''} onChange={(event) => set({ date: event.currentTarget.value })} /></label>
          : <label>Weekday<select className="select" value={row.weekday} onChange={(event) => set({ weekday: Number(event.currentTarget.value) })}>
            {weekdays.map((name, i) => <option key={name} value={i}>{name}</option>)}</select></label>}
        <label>From<input type="time" required className="input" value={row.start.slice(0, 5)} onChange={(event) => set({ start: event.currentTarget.value })} /></label>
        <label>Until<input type="time" required className="input" value={row.end.slice(0, 5)} onChange={(event) => set({ end: event.currentTarget.value })} /></label>
      </div><button className="btn btn-sm btn-ghost w-fit" type="button" onClick={() => change(rows.filter((_, i) => i !== index))}>Remove window</button></fieldset>
    })}
    <button className="btn btn-sm btn-outline w-fit" type="button" disabled={rows.length >= 60}
      onClick={() => change([...rows, { kind: 'unavailable', weekday: 0, date: null, start: '09:00', end: '10:00' }])}>Add availability window</button>
  </fieldset>
}
