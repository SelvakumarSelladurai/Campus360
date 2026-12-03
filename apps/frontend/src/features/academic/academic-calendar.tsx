import { useRef, useState, type FormEvent } from 'react'
import { AcademicSettings } from '../dashboard/academic-settings'
import type { Settings } from '../dashboard/campus-settings.schema'
import { workspaceRequest } from '../dashboard/roles.api'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { academicPath, calendar, periods } from './academic-config'

export function AcademicLoad({ error, retry, label }: { error?: string; retry: () => void; label: string }) {
  return error ? <div className="dashboard-message"><p className="form-error" role="alert">{error}</p>
    <button className="btn btn-sm mt-2" type="button" onClick={retry}>Try again</button></div>
    : <div className="dashboard-message" role="status"><span className="sr-only">Loading {label}…</span><div className="dashboard-skeleton rounded-box" /></div>
}

export function AcademicPeriods({ institutionId, editable }: { institutionId: number; editable: boolean }) {
  const { data, error, reload } = useWorkspaceData(academicPath('periods'), periods)
  if (!data) return <AcademicLoad error={error} retry={reload} label="academic periods" />
  if (data.institutionId !== institutionId) return <p role="alert">The active institution changed. Reload the workspace.</p>
  return <PeriodsEditor snapshot={data} editable={editable} />
}

function PeriodsEditor({ snapshot, editable }: { snapshot: ReturnType<typeof periods.parse>; editable: boolean }) {
  const [saved, setSaved] = useState(snapshot)
  const [draft, setDraft] = useState<Settings['academic']>(snapshot.academic)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const changed = JSON.stringify(draft) !== JSON.stringify(saved.academic)
  const dialog = useRef<HTMLDialogElement>(null)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current || !changed || !editable) return
    dialog.current?.close()
    lock.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = periods.parse(await workspaceRequest(academicPath('periods'), {
        method: 'PUT', body: JSON.stringify({ version: saved.version, academic: draft }),
      }))
      setSaved(next)
      setDraft(next.academic)
      setNotice('Academic periods saved.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Academic periods could not be saved.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return <section className="dashboard-panel dashboard-message grid gap-4" aria-labelledby="academic-period-title">
    <h2 className="font-semibold" id="academic-period-title">Academic years and scheduled terms</h2>
    {saved.academic.years.length > 0 && <ul className="grid gap-2">{saved.academic.years.map((year) => <li key={year.start}>
      <strong>{year.name}</strong> · {year.start} to {year.end} · {year.start > saved.today ? 'Upcoming' : year.end < saved.today ? 'Completed' : 'Active'}{year.current ? ' · Current' : ''}
      {!editable && year.terms.length > 0 && <ul className="pl-4">{year.terms.map((term) => <li key={term.start}>{term.name} · {term.start} to {term.end}</li>)}</ul>}
    </li>)}</ul>}
    {!editable && saved.academic.years.length === 0 && <p>No academic years configured.</p>}
    {editable && <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); dialog.current?.showModal() }}>
      <fieldset disabled={busy}><AcademicSettings value={draft} change={setDraft} /></fieldset>
      {error && <p role="alert" className="form-error">{error}</p>}
      <p role="status">{notice}</p>
      <div className="flex flex-wrap gap-2"><button className="btn btn-primary" disabled={!changed || busy}>Save periods</button>
        <button type="button" className="btn" disabled={!changed || busy} onClick={() => { setDraft(saved.academic); setError('') }}>Cancel changes</button></div>
    </form>}
    <dialog className="modal" ref={dialog} aria-labelledby="period-confirm">
      <div className="modal-box"><h2 className="font-semibold" id="period-confirm">Save academic periods?</h2>
        <p className="my-3">These dates and holidays also appear in Campus Settings.</p>
        <form className="modal-action" onSubmit={(event) => void save(event)}>
          <button type="button" className="btn" onClick={() => dialog.current?.close()}>Cancel</button>
          <button className="btn btn-primary" type="submit">Save periods</button>
        </form>
      </div>
    </dialog>
  </section>
}

export function CalendarPage({ institutionId }: { institutionId: number }) {
  const { data, error, reload } = useWorkspaceData(academicPath('periods'), periods)
  if (!data) return <AcademicLoad error={error} retry={reload} label="calendar settings" />
  if (data.institutionId !== institutionId) return <p role="alert">The active institution changed. Reload the workspace.</p>
  return <CalendarView today={data.today} institutionId={institutionId} />
}

function CalendarView({ today, institutionId }: { today: string; institutionId: number }) {
  const first = `${today.slice(0, 7)}-01`
  const last = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10)
  const [range, setRange] = useState({ start: first, end: last })
  const [mode, setMode] = useState<'list' | 'calendar'>('list')
  const { data, error, reload } = useWorkspaceData(academicPath(`calendar?${new URLSearchParams(range)}`), calendar)
  const dates: string[] = []
  const monthStart = new Date(`${range.start}T00:00:00Z`)
  monthStart.setUTCDate(1)
  for (const day = new Date(monthStart); day.getUTCMonth() === monthStart.getUTCMonth(); day.setUTCDate(day.getUTCDate() + 1)) {
    dates.push(day.toISOString().slice(0, 10))
  }
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  return <section className="dashboard-panel dashboard-message grid gap-4" aria-labelledby="academic-calendar-title">
    <h2 id="academic-calendar-title" className="font-semibold">Campus calendar</h2>
    <form className="dashboard-member-filters" onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      setRange({ start: String(form.get('start')), end: String(form.get('end')) })
    }}>
      <label>From <input name="start" type="date" required className="input input-sm" defaultValue={range.start} /></label>
      <label>Through <input name="end" type="date" required className="input input-sm" defaultValue={range.end} /></label>
      <button className="btn btn-sm btn-outline">Apply dates</button>
    </form>
    <div className="flex gap-2">{(['list', 'calendar'] as const).map((view) => <button key={view} type="button"
      className="btn btn-sm capitalize" aria-pressed={mode === view} onClick={() => setMode(view)}>{view} view</button>)}</div>
    {!data ? <AcademicLoad error={error} retry={reload} label="calendar dates" />
      : data.institutionId !== institutionId ? <p role="alert">The active institution changed. Reload the workspace.</p>
        : <>
          <p>Working days: {data.workingDays.length ? data.workingDays.join(', ') : 'No working days configured'}</p>
          {mode === 'list' ? (!data.items.length ? <p role="status">No events in this date range.</p> : <ul className="grid gap-2">
            {data.items.map((item, i) => <li key={i}><strong>{item.name}</strong> · {item.start}{item.end !== item.start ? ` to ${item.end}` : ''} · {item.category}</li>)}
          </ul>) : <div className="member-table-scroll" tabIndex={0} role="region" aria-label="Monthly calendar">
            <table className="dashboard-member-table academic-month"><caption>{new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(monthStart)}</caption>
              <thead><tr>{weekdays.map((day) => <th key={day} scope="col">{day}</th>)}</tr></thead>
              <tbody>{Array.from({ length: Math.ceil((monthStart.getUTCDay() + dates.length) / 7) }, (_, week) => <tr key={week}>
                {weekdays.map((name, index) => {
                  const day = dates[week * 7 + index - monthStart.getUTCDay()]
                  return <td key={name}>{day && <><time dateTime={day}>{Number(day.slice(-2))}</time>
                    {day >= range.start && day <= range.end && <ul>{data.items.filter((item) => item.start <= day && day <= item.end)
                      .map((item, i) => <li key={i}>{item.name}</li>)}</ul>}</>}</td>
                })}
              </tr>)}</tbody>
            </table><p>Month view shows the month containing the start date. List view shows the entire selected range.</p>
          </div>}
        </>}
  </section>
}
