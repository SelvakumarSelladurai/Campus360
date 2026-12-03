import { useRef, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { workspaceRequest } from '../dashboard/roles.api'
import { academicPath, choices, periods, resources, type AcademicRecord, type Allocation, type Field, type Kind } from './academic-config'

function ChoiceField({ source, label, value, onChange, status }: {
  source: NonNullable<Field['source']>; label: string; value: number | undefined;
  onChange: (id: number) => void; status?: string
}) {
  const [query, setQuery] = useState({ q: '', page: '1' })
  const params = new URLSearchParams({ ...query, ...(status ? { status } : {}) })
  const { data, error, reload } = useWorkspaceData(academicPath(`${source}?${params}`), choices)
  const selected = data?.items.some((item) => item.id === value)
  return <div className="grid gap-2 min-w-0">
    <label>Search {label.toLowerCase()}<input className="input input-sm w-full" type="search" maxLength={120}
      value={query.q} onChange={(event) => setQuery({ q: event.currentTarget.value, page: '1' })} /></label>
    <label>{label}<select className="select w-full" required value={value ?? ''} onChange={(event) => onChange(Number(event.currentTarget.value))}>
      <option value="">Select {label.toLowerCase()}</option>
      {!!value && !selected && <option value={value}>Selected record #{value}</option>}
      {data?.items.map((item) => <option value={item.id} key={item.id}>{item.name} ({item.code})</option>)}
    </select></label>
    {!data && !error && <small role="status">Loading choices…</small>}
    {data?.items.length === 0 && <small role="status">No matching choices.</small>}
    {error && <div><small role="alert">{error}</small> <button type="button" className="btn btn-xs" onClick={reload}>Retry</button></div>}
    {!!data?.total && data.total > 15 && <div className="flex gap-2">
      <button type="button" className="btn btn-xs" disabled={query.page === '1'}
        onClick={() => setQuery({ ...query, page: String(Number(query.page) - 1) })}>Previous choices</button>
      <button type="button" className="btn btn-xs" disabled={Number(query.page) * 15 >= data.total}
        onClick={() => setQuery({ ...query, page: String(Number(query.page) + 1) })}>Next choices</button>
    </div>}
  </div>
}

function YearField({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  const { data, error, reload } = useWorkspaceData(academicPath('periods'), periods)
  return <div className="grid gap-1">
    <label>{label}<select className="select w-full" value={value} required onChange={(event) => change(event.currentTarget.value)}>
      <option value="">Select an academic year</option>
      {data?.academic.years.map((year) => <option key={year.start} value={year.start}>{year.name}</option>)}
    </select></label>
    {!data && !error && <small role="status">Loading years…</small>}
    {data?.academic.years.length === 0 && <small>Configure an academic year first.</small>}
    {error && <div><small role="alert">{error}</small> <button type="button" className="btn btn-xs" onClick={reload}>Retry</button></div>}
  </div>
}

export function AcademicRecordForm({ kind, record, revision, canPublish, onSaved, onCancel }: {
  kind: Kind; record?: AcademicRecord; revision?: boolean; canPublish: boolean;
  onSaved: (id: number) => void; onCancel: () => void
}) {
  const config = resources[kind]
  const existing = !!record && !revision
  const published = existing && record.status === 'published'
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(config.fields.map((field) => [
    field.key, revision && field.key === 'revision' ? Number(record?.revision) + 1 : record?.[field.key]
      ?? (field.type === 'select' ? field.options?.[0] : field.min === 0 ? 0 : undefined),
  ])))
  const [allocations, setAllocations] = useState<Allocation[]>(record?.allocations ?? [])
  const [status, setStatus] = useState(revision ? 'draft' : record?.status ?? (kind === 'curricula' ? 'draft' : 'active'))
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)

  function change(key: string, value: unknown) {
    setValues((previous) => ({ ...previous, [key]: value }))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    if ((published || status === 'archived' || status === 'published') && !confirmed) {
      setConfirmed(true)
      return
    }
    const form = new FormData(event.currentTarget)
    const code = published ? record.code : form.get('code')
    const name = published ? record.name : form.get('name')
    const payload = { ...values, code, name, status: published ? 'archived' : status, ...(kind === 'curricula' ? {
      allocations: allocations.map(({ semester, subjectId, category }) => ({ semester, subjectId, category })),
    } : {}) }
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const path = academicPath(existing ? `${kind}/${record.id}` : kind)
      const result = z.object({ id: z.number() }).parse(await workspaceRequest(path, {
        method: existing ? 'PUT' : 'POST', body: JSON.stringify({ version: existing ? record.version : 0, record: payload }),
      }))
      onSaved(result.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The record could not be saved.')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const options = kind === 'curricula'
    ? published ? ['archived'] : existing && canPublish ? ['draft', 'published', 'archived'] : ['draft']
    : existing ? ['active', 'inactive', 'archived'] : ['active', 'inactive']

  return <form className="grid gap-4" onChange={() => setConfirmed(false)} onSubmit={(event) => void submit(event)}>
    {error && <p role="alert" className="form-error">{error}</p>}
    <fieldset disabled={busy} className="grid gap-4 min-w-0">
      {!published && <div className="settings-grid">
        <label>Name<input className="input" name="name" required maxLength={160} defaultValue={record?.name} /></label>
        <label>Code<input className="input" name="code" required maxLength={30} pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,29}"
          defaultValue={revision ? undefined : record?.code} /></label>
        {config.fields.map((field) => {
          const value = values[field.key]
          const text = typeof value === 'string' || typeof value === 'number' ? value : ''
          if (field.type === 'lines') return <label key={field.key}>{field.label}
            <textarea className="textarea" placeholder="Optional, one name per line" defaultValue={Array.isArray(value) ? value.join('\n') : ''}
              onChange={(event) => change(field.key, event.currentTarget.value.split('\n').map((line) => line.trim()).filter(Boolean))} />
          </label>
          if (existing && (field.type === 'reference' || field.type === 'year' || field.key === 'revision')) return <p key={field.key}>{field.label}<br /><strong>{field.type === 'reference' ? `#${text}` : text}</strong></p>
          if (field.type === 'reference' && field.source) return <ChoiceField key={field.key} source={field.source} label={field.label}
            value={typeof value === 'number' ? value : undefined} onChange={(id) => change(field.key, id)}
            status={field.source === 'curricula' ? 'published' : undefined} />
          if (field.type === 'year') return <YearField key={field.key} label={field.label} value={String(text)} change={(item) => change(field.key, item)} />
          return <label key={field.key}>{field.label}
            {field.type === 'select' ? <select className="select" value={text} onChange={(event) => change(field.key, event.currentTarget.value)}>
              {field.options?.map((option) => <option key={option}>{option}</option>)}
            </select> : field.type === 'textarea' ? <textarea className="textarea" maxLength={2000} value={text}
              onChange={(event) => change(field.key, event.currentTarget.value)} />
              : <input required className="input" type={field.type} min={field.min} max={field.max} value={text}
                onChange={(event) => change(field.key, field.type === 'number' && event.currentTarget.value ? event.currentTarget.valueAsNumber : event.currentTarget.value)} />}
          </label>
        })}
      </div>}
      {published ? <p>Archiving preserves this published curriculum and its subject snapshots.</p> : <label>Status
        <select className="select ml-2 capitalize" value={status} onChange={(event) => setStatus(event.currentTarget.value)}>
          {options.map((option) => <option key={option}>{option}</option>)}
        </select>
      </label>}
      {kind === 'curricula' && !published && <fieldset className="settings-block">
        <legend>Semester subject allocations</legend>
        {allocations.map((item, index) => {
          const update = (patch: Partial<Allocation>) => setAllocations((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row))
          return <fieldset key={index} className="settings-block">
            <legend>Allocation {index + 1}</legend>
            <div className="settings-grid">
              <label>Semester number<input className="input" type="number" min={1} max={24} required value={Number.isNaN(item.semester) ? '' : item.semester}
                onChange={(event) => update({ semester: event.currentTarget.valueAsNumber })} /></label>
              <ChoiceField source="subjects" status="active" label="Subject" value={item.subjectId} onChange={(subjectId) => update({ subjectId })} />
              <label>Credit category<select className="select" value={item.category} onChange={(event) => update({
                category: event.currentTarget.value === 'elective' ? 'elective' : 'core',
              })}><option value="core">Core</option><option value="elective">Elective</option></select></label>
            </div>
            <button className="btn btn-sm btn-ghost w-fit" type="button" onClick={() => setAllocations((rows) => rows.filter((_, i) => i !== index))}>Remove allocation</button>
          </fieldset>
        })}
        <button type="button" className="btn btn-sm btn-outline w-fit" disabled={allocations.length >= 400}
          onClick={() => setAllocations((rows) => [...rows, { semester: 1, subjectId: 0, category: 'core' }])}>Add subject allocation</button>
      </fieldset>}
      {confirmed && <p className="dashboard-message" role="status">{status === 'published' && !published
        ? 'Publishing locks the curriculum and captures subject names, codes, and credits.'
        : 'Archiving makes this record read-only and preserves its history.'}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary" type="submit">
          {busy ? 'Saving…' : confirmed ? 'Confirm and save' : published ? 'Archive curriculum' : status === 'published' ? 'Publish curriculum' : status === 'archived' ? 'Archive record' : 'Save record'}
        </button>
        <button className="btn" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
  </form>
}
