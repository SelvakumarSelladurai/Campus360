import type { Settings } from './campus-settings.schema'

type Academic = Settings['academic']
type Year = Academic['years'][number]
type Period = Year['terms'][number]

function PeriodFields({ value, change }: { value: Period; change: (value: Period) => void }) {
  return <div className="settings-grid">
    <label>Name<input className="input" required maxLength={160} value={value.name} onChange={(e) => change({ ...value, name: e.target.value })} /></label>
    <label>Starts<input className="input" type="date" required value={value.start} onChange={(e) => change({ ...value, start: e.target.value })} /></label>
    <label>Ends<input className="input" type="date" required min={value.start || undefined} value={value.end} onChange={(e) => change({ ...value, end: e.target.value })} /></label>
  </div>
}

const blankPeriod = { name: '', start: '', end: '' }

export function AcademicSettings({ value, change }: { value: Academic; change: (value: Academic) => void }) {
  function updateYear(index: number, updated: Year) {
    change({ ...value, years: value.years.map((year, i) => i === index ? updated : year) })
  }

  return <div className="grid gap-5">
    <div className="grid gap-3">
      <h3 className="font-semibold">Academic years</h3>
      {value.years.length === 0 && <p>No academic years configured.</p>}
      {value.years.map((year, index) => <fieldset className="settings-block" key={index}>
        <legend>Academic year {index + 1}</legend>
        <PeriodFields value={year} change={(item) => updateYear(index, { ...year, ...item })} />
        <label className="flex items-center gap-2"><input type="checkbox" className="checkbox checkbox-sm" checked={year.current} onChange={(event) => {
          change({ ...value, years: value.years.map((entry, i) => ({ ...entry, current: i === index && event.target.checked })) })
        }} /> Current academic year</label>
        {year.terms.map((term, i) => <fieldset className="settings-block" key={i}>
          <legend>Term {i + 1}</legend>
          <PeriodFields value={term} change={(item) => updateYear(index, { ...year, terms: year.terms.map((old, current) => current === i ? item : old) })} />
          <button type="button" className="btn btn-sm btn-ghost w-fit" onClick={() => updateYear(index, { ...year, terms: year.terms.filter((_, current) => current !== i) })}>Remove term</button>
        </fieldset>)}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-sm btn-outline" disabled={year.terms.length >= 12} onClick={() => updateYear(index, { ...year, terms: [...year.terms, blankPeriod] })}>Add term</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => change({ ...value, years: value.years.filter((_, i) => i !== index) })}>Remove year</button>
        </div>
      </fieldset>)}
      <button type="button" className="btn btn-sm btn-outline w-fit" disabled={value.years.length >= 30} onClick={() => change({ ...value, years: [...value.years, { ...blankPeriod, current: false, terms: [] }] })}>Add academic year</button>
    </div>
    <div className="grid gap-3">
      <h3 className="font-semibold">Institution holidays</h3>
      {value.holidays.length === 0 && <p>No holidays configured.</p>}
      {value.holidays.map((holiday, index) => {
        const update = (item: typeof holiday) => change({ ...value, holidays: value.holidays.map((old, i) => i === index ? item : old) })
        return <fieldset className="settings-block" key={index}><legend>Holiday {index + 1}</legend>
          <div className="settings-grid">
            <label>Name<input required className="input" maxLength={160} value={holiday.name} onChange={(e) => update({ ...holiday, name: e.target.value })} /></label>
            <label>Date<input className="input" type="date" required value={holiday.date} onChange={(e) => update({ ...holiday, date: e.target.value })} /></label>
          </div>
          <button className="btn btn-sm btn-ghost w-fit" type="button" onClick={() => change({ ...value, holidays: value.holidays.filter((_, i) => i !== index) })}>Remove holiday</button>
        </fieldset>
      })}
      <button type="button" className="btn btn-sm btn-outline w-fit" disabled={value.holidays.length >= 120} onClick={() => change({ ...value, holidays: [...value.holidays, { name: '', date: '' }] })}>Add holiday</button>
    </div>
  </div>
}
