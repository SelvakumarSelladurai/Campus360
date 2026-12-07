import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { choiceSchema, codePattern, studentPath, type ChoiceKind, type Placement, type Profile } from './student-data'

export function StudentLoad({ error, reload, label }: { error?: string; reload: () => void; label: string }) {
  return error ? <div className="dashboard-message"><p className="form-error" role="alert">{error}</p>
    <button className="btn btn-sm mt-2" onClick={reload}>Retry</button></div>
    : <div className="dashboard-message" role="status"><span className="sr-only">Loading {label}…</span><div className="dashboard-skeleton rounded-box" /></div>
}

export function StudentChoices({ kind, label, value, onChange, required = false, activeOnly = false, endpoint = studentPath, describe = (item) => item.name }: {
  kind: ChoiceKind | 'subjects' | 'buildings' | 'floors'; endpoint?: (suffix: string) => string;
  describe?: (item: ReturnType<typeof choiceSchema.parse>['items'][number]) => string; label: string; value: string; onChange: (value: string, label?: string) => void; required?: boolean; activeOnly?: boolean
}) {
  const [search, setSearch] = useState('')
  const [request, setRequest] = useState({ q: '', page: 1 })
  const [selectedName, setSelectedName] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setRequest({ q: search.trim(), page: 1 }), 250)
    return () => window.clearTimeout(timer)
  }, [search])
  const params = new URLSearchParams({ q: request.q, page: String(request.page), activeOnly: String(activeOnly) })
  const { data, error, reload } = useWorkspaceData(endpoint(`choices/${kind}?${params}`), choiceSchema)
  const options = data?.items ?? []
  const selected = options.some((option) => String(option.id) === value)
  return <div className="grid gap-2 min-w-0">
    <label>Search {label.toLowerCase()}<input type="search" maxLength={120} className="input input-sm w-full"
      value={search} onChange={(event) => setSearch(event.currentTarget.value)} /></label>
    <label>{label}<select className="select w-full" required={required} value={value} onChange={(event) => {
      const option = options.find((item) => String(item.id) === event.currentTarget.value)
      const name = option ? describe(option) : undefined
      setSelectedName(name ?? '')
      onChange(event.currentTarget.value, name)
    }}>
      <option value="">{required ? 'Choose an option' : 'All'}</option>
      {value && !selected && <option value={value}>{selectedName || value}</option>}
      {options.map((option) => <option key={option.id} value={option.id}>{describe(option)}{option.status && option.status !== 'active' ? ` (${option.status})` : ''}</option>)}
    </select></label>
    {!data && !error && <small role="status">Loading options…</small>}
    {error && <div><small role="alert">{error}</small> <button className="btn btn-xs" type="button" onClick={reload}>Retry</button></div>}
    {data?.total === 0 && <small>No matching options.</small>}
    {!!data && data.total > 20 && <div className="flex gap-2">
      <button className="btn btn-xs" type="button" disabled={request.page === 1} onClick={() => setRequest({ ...request, page: request.page - 1 })}>Previous options</button>
      <button className="btn btn-xs" type="button" disabled={request.page * 20 >= data.total} onClick={() => setRequest({ ...request, page: request.page + 1 })}>Next options</button>
    </div>}
  </div>
}

export function StudentProfileFields({ value, change }: { value: Profile; change: (profile: Profile) => void }) {
  return <div className="settings-grid">
    <label>Full name<input className="input" required maxLength={160} value={value.name} onChange={(event) => change({ ...value, name: event.currentTarget.value })} /></label>
    <label>Student email<input className="input" type="email" required maxLength={254} value={value.email} onChange={(event) => change({ ...value, email: event.currentTarget.value })} /></label>
    <label>Contact number<input className="input" type="tel" maxLength={35} value={value.phone} onChange={(event) => change({ ...value, phone: event.currentTarget.value })} /></label>
    <label>Postal address<textarea className="textarea" maxLength={500} value={value.address} onChange={(event) => change({ ...value, address: event.currentTarget.value })} /></label>
  </div>
}

export function GuardianFields({ value, change }: { value: Profile; change: (profile: Profile) => void }) {
  return <fieldset className="settings-block"><legend>Guardian and emergency contacts</legend>
    {value.guardians.length === 0 && <p className="text-sm">No contacts added. This step is optional.</p>}
    {value.guardians.map((row, index) => {
      const update = (patch: Partial<typeof row>) => change({ ...value, guardians: value.guardians.map((old, i) => i === index ? { ...old, ...patch } : old) })
      return <fieldset className="settings-block" key={index}><legend>Contact {index + 1}</legend>
        <div className="settings-grid">
          <label>Name<input className="input" required maxLength={160} value={row.name} onChange={(event) => update({ name: event.currentTarget.value })} /></label>
          <label>Relationship<input className="input" required maxLength={160} value={row.relationship} onChange={(event) => update({ relationship: event.currentTarget.value })} /></label>
          <label>Email<input className="input" type="email" maxLength={254} value={row.email ?? ''} onChange={(event) => update({ email: event.currentTarget.value || null })} /></label>
          <label>Phone<input className="input" type="tel" maxLength={35} value={row.phone} onChange={(event) => update({ phone: event.currentTarget.value })} /></label>
          <label className="flex gap-2"><input className="checkbox checkbox-sm" type="checkbox" checked={row.emergency} onChange={(event) => update({ emergency: event.currentTarget.checked })} />Emergency contact</label>
          <label className="flex gap-2"><input className="checkbox checkbox-sm" type="checkbox" checked={row.contactAllowed} onChange={(event) => update({ contactAllowed: event.currentTarget.checked })} />Institution may contact</label>
        </div>
        <button className="btn btn-sm btn-ghost w-fit" type="button" onClick={() => change({ ...value, guardians: value.guardians.filter((_, i) => i !== index) })}>Remove contact</button>
      </fieldset>
    })}
    <button className="btn btn-sm btn-outline w-fit" type="button" disabled={value.guardians.length >= 5} onClick={() => change({
      ...value, guardians: [...value.guardians, { name: '', relationship: '', email: null, phone: '', emergency: false, contactAllowed: false }],
    })}>Add contact</button>
  </fieldset>
}

export function PlacementFields({ value, change, onSection, includeDate = true }: {
  value: Placement; change: (placement: Placement) => void; onSection?: (label: string) => void; includeDate?: boolean
}) {
  return <div className="settings-grid">
    <StudentChoices kind="sections" label="Section and admission batch" value={value.sectionId ? String(value.sectionId) : ''}
      onChange={(sectionId, label) => { change({ ...value, sectionId: Number(sectionId) }); onSection?.(label ?? '') }} required activeOnly />
    <StudentChoices kind="terms" label="Academic term" value={value.termStart} onChange={(termStart) => change({ ...value, termStart })} required />
    <label>Semester<input className="input" type="number" min={1} max={24} required value={value.semester || ''}
      onChange={(event) => change({ ...value, semester: Number(event.currentTarget.value) })} /></label>
    <label>Roll number<input className="input" required maxLength={30} pattern={codePattern} value={value.rollNumber}
      onChange={(event) => change({ ...value, rollNumber: event.currentTarget.value })} /></label>
    {includeDate && <label>Effective date<input type="date" required className="input" value={value.effectiveOn}
      onChange={(event) => change({ ...value, effectiveOn: event.currentTarget.value })} /></label>}
  </div>
}

export function StudentDialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const open = useCallback((element: HTMLDialogElement | null) => {
    if (element && !element.open) element.showModal()
  }, [])
  return <dialog className="modal" aria-label={title} ref={open} onClose={(event) => { if (!event.currentTarget.open) onClose() }}>
    <section className="modal-box max-w-3xl"><h2 className="font-semibold text-lg mb-4">{title}</h2>{children}</section>
  </dialog>
}
