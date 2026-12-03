import { useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { z } from 'zod'
import {
  blankPlacement, blankProfile, changeStudent, codePattern, placement, profile, studentBase,
} from './student-data'
import { GuardianFields, PlacementFields, StudentProfileFields } from './student-fields'

const steps = ['Identity and contact', 'Academic placement', 'Guardians', 'Review admission']

export function StudentAdmission() {
  const [step, setStep] = useState(0)
  const [person, setPerson] = useState(blankProfile)
  const [assignment, setAssignment] = useState(blankPlacement)
  const [registration, setRegistration] = useState('')
  const [admission, setAdmission] = useState('')
  const [sectionLabel, setSectionLabel] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const navigate = useNavigate()

  function move(next: number) {
    setError('')
    setStep(next)
    requestAnimationFrame(() => heading.current?.focus())
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    setError('')
    const personal = profile.safeParse(person)
    const academic = placement.safeParse(assignment)
    if ((step === 0 || step === 2 || step === 3) && !personal.success) {
      setError('Check the name, email address, and contact number for the student and each guardian.')
      return
    }
    if ((step === 1 || step === 3) && !academic.success) {
      setError('Choose a section and term, then provide a valid semester, roll number, and effective date.')
      return
    }
    if (step < steps.length - 1) { move(step + 1); return }
    lock.current = true
    setBusy(true)
    try {
      const result = z.object({ id: z.number() }).parse(await changeStudent('', 'POST', {
        profile: person, registrationNumber: registration, admissionNumber: admission || null, placement: assignment,
      }))
      void navigate(`${studentBase}/${result.id}`, { state: { admitted: true } })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Admission failed.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return <section className="dashboard-panel dashboard-message grid gap-4" aria-labelledby="admission-step">
    <Link className="text-link w-fit" to={studentBase}>Back to students</Link>
    <ol className="student-steps" aria-label="Admission steps">{steps.map((label, index) =>
      <li key={label} aria-current={index === step ? 'step' : undefined}>{label}</li>)}</ol>
    <h2 className="text-lg font-semibold" id="admission-step" tabIndex={-1} ref={heading}>{steps[step]}</h2>
    <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
      {error && <p className="form-error" role="alert">{error}</p>}
      <fieldset className="grid gap-4" disabled={busy}>
        {step === 0 && <><StudentProfileFields value={person} change={setPerson} /><div className="settings-grid">
          <label>Registration number<input className="input" required pattern={codePattern} value={registration}
            onChange={(event) => setRegistration(event.currentTarget.value)} /></label>
          <label>Admission number (optional)<input className="input" pattern={codePattern} value={admission}
            onChange={(event) => setAdmission(event.currentTarget.value)} /></label>
        </div></>}
        {step === 1 && <><p className="text-sm">The section determines the program, batch, and published curriculum.</p>
          <PlacementFields value={assignment} change={setAssignment} onSection={setSectionLabel} /></>}
        {step === 2 && <GuardianFields value={person} change={setPerson} />}
        {step === 3 && <dl className="settings-grid">
          <div><dt>Student</dt><dd>{person.name} · {person.email}</dd></div>
          <div><dt>Registration</dt><dd>{registration}</dd></div>
          <div><dt>Placement</dt><dd>{sectionLabel || `Section #${assignment.sectionId}`} · Semester {assignment.semester}</dd></div>
          <div><dt>Term and start date</dt><dd>{assignment.termStart} · {assignment.effectiveOn}</dd></div>
          <div><dt>Roll number</dt><dd>{assignment.rollNumber}</dd></div>
          <div><dt>Guardian or emergency contacts</dt><dd>{person.guardians.length}</dd></div>
        </dl>}
        <div className="flex flex-wrap gap-2">
          {step > 0 && <button type="button" className="btn" onClick={() => move(step - 1)}>Back</button>}
          <button type="submit" className="btn btn-primary">{busy ? 'Admitting…' : step === 3 ? 'Confirm admission' : 'Continue'}</button>
        </div>
      </fieldset>
    </form>
  </section>
}
