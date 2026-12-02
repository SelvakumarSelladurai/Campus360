import { useEffect, useRef, useState } from 'react'
import { LuSave } from 'react-icons/lu'
import { Link } from 'react-router'
import { apiFetch } from '../../services/api-client'
import { invitationRoles } from '../auth/auth.schema'
import { AcademicSettings } from './academic-settings'
import { institutionSettingsSchema, logoUrl, type Settings, type SettingsSnapshot } from './campus-settings.schema'
import { workspaceRequest } from './roles.api'
import { useWorkspaceData } from './use-workspace-data'

const categories = ['General', 'Branding', 'Regional', 'Academic', 'Membership'] as const
const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const fields = [
  ['email', 'Official email', 'email'], ['phone', 'Contact number', 'tel'], ['website', 'Website', 'url'],
  ['address', 'Street address', 'text'], ['city', 'City', 'text'], ['region', 'State or region', 'text'],
  ['postalCode', 'Postal code', 'text'], ['country', 'Country', 'text'],
] as const

export function CampusSettingsPage({ institutionId, editable, canReadAudit, onSaved }: {
  institutionId: number; editable: boolean; canReadAudit: boolean; onSaved: () => void
}) {
  const { data, error, reload } = useWorkspaceData('settings', institutionSettingsSchema)
  if (error) return <div className="dashboard-panel dashboard-message">
    <p role="alert">{error}</p><button className="btn btn-sm mt-2" onClick={reload}>Try again</button>
  </div>
  if (!data) return <div className="dashboard-panel dashboard-skeleton" role="status"><span className="sr-only">Loading campus settings…</span></div>
  if (data.institutionId !== institutionId) return <p className="form-error" role="alert">The active institution changed. Reload the workspace.</p>
  return <SettingsEditor initial={data} editable={editable} canReadAudit={canReadAudit} onSaved={onSaved} onReload={reload} />
}

function SettingsEditor({ initial, editable, canReadAudit, onSaved, onReload }: {
  initial: SettingsSnapshot; editable: boolean; canReadAudit: boolean; onSaved: () => void; onReload: () => void
}) {
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState(initial.settings)
  const [domains, setDomains] = useState(initial.settings.membership.emailDomains.join(', '))
  const [category, setCategory] = useState<(typeof categories)[number]>('General')
  const [file, setFile] = useState<{ data: File; preview: string } | null>(null)
  const busyRef = useRef(false)
  const saveDialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved.settings) || domains !== saved.settings.membership.emailDomains.join(', ')
  const unsaved = dirty || !!file

  useEffect(() => {
    if (!unsaved) return
    function beforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = '' }
    function guard(event: MouseEvent) {
      const exit = event.target instanceof Element ? event.target.closest('a[href], [data-workspace-exit]') : null
      if (exit && !exit.getAttribute('href')?.startsWith('#') && !window.confirm('Leave without saving your changes?')) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('beforeunload', beforeUnload)
    document.addEventListener('click', guard, true)
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      document.removeEventListener('click', guard, true)
    }
  }, [unsaved])
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.preview) }, [file])

  function update<K extends keyof Settings>(section: K, change: Partial<Settings[K]>) {
    setDraft((current) => ({ ...current, [section]: { ...current[section], ...change } }))
  }

  function accept(snapshot: SettingsSnapshot) {
    if (snapshot.institutionId !== initial.institutionId) throw new Error('The active institution changed.')
    setSaved(snapshot)
    setDraft(snapshot.settings)
    setDomains(snapshot.settings.membership.emailDomains.join(', '))
    setNotice('Campus settings saved.')
    onSaved()
  }

  async function save() {
    if (busyRef.current || !editable || !dirty) return
    busyRef.current = true
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      const settings = {
        ...draft,
        membership: { ...draft.membership, emailDomains: domains.split(/[\s,]+/).map((domain) => domain.trim().toLowerCase()).filter(Boolean) },
      }
      accept(institutionSettingsSchema.parse(await workspaceRequest('settings', {
        method: 'PUT', body: JSON.stringify({ version: saved.version, settings }),
      })))
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'Settings could not be saved.')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function changeLogo(remove = false) {
    if (busyRef.current || !editable || dirty || (!remove && !file)) return
    if (!window.confirm(remove ? 'Remove the institution logo?' : 'Replace the institution logo?')) return
    busyRef.current = true
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      const response = await apiFetch(`api/workspace/settings/logo?version=${saved.version}`, {
        method: remove ? 'DELETE' : 'PUT', credentials: 'include', cache: 'no-store',
        body: remove ? undefined : file?.data,
        headers: remove || !file ? undefined : { 'Content-Type': file.data.type },
        signal: AbortSignal.timeout(15_000),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(typeof result?.detail === 'string' ? result.detail : 'The logo could not be updated.')
      accept(institutionSettingsSchema.parse(result))
      setFile(null)
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'The logo could not be updated.')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const g = draft.general
  const r = draft.regional
  const m = draft.membership
  const preview = file?.preview ?? (saved.hasLogo ? logoUrl(saved.institutionId, saved.version) : `${import.meta.env.BASE_URL}campus360-favicon.png`)

  return <section className="dashboard-panel" aria-labelledby="settings-section">
    <header className="dashboard-panel-header">
      <nav className="settings-nav" aria-label="Settings categories">
        {categories.map((item) => <button className="btn btn-sm" type="button" aria-pressed={category === item} key={item} onClick={() => setCategory(item)}>{item}</button>)}
        {canReadAudit && <Link className="btn btn-sm btn-ghost" to="/workspace/audit-logs">Audit history</Link>}
      </nav>
    </header>
    <form className="dashboard-message grid gap-4" onSubmit={(event) => {
      event.preventDefault()
      if (editable && dirty && !busyRef.current && !saveDialog.current?.open) saveDialog.current?.showModal()
    }}>
      <h2 id="settings-section" className="text-xl font-bold">{category}</h2>
      {notice && <p className="form-notice" role="status">{notice}</p>}
      {failure && <p className="form-error" role="alert">{failure}</p>}
      <fieldset className="grid min-w-0 gap-4" disabled={!editable || busy}>
        {category === 'General' && <>
          <div className="settings-grid">
            <label>Institution name<input className="input" required maxLength={160} value={g.name} onChange={(e) => update('general', { name: e.target.value })} /></label>
            <label>Institution code<input className="input" maxLength={20} pattern="[A-Z0-9][A-Z0-9\-]{1,19}" value={g.code ?? ''} onChange={(e) => update('general', { code: e.target.value.toUpperCase() || null })} /></label>
            <label>Institution type<select className="select" value={g.institutionType} onChange={(e) => update('general', { institutionType: e.target.value })}>
              <option value="">Unspecified</option>{['university', 'college', 'school', 'other'].map((type) => <option key={type}>{type}</option>)}
            </select></label>
            <label>Established year<input className="input" type="number" min={1000} max={new Date().getFullYear()} value={g.establishedYear ?? ''} onChange={(e) => update('general', { establishedYear: e.target.value ? Number(e.target.value) : null })} /></label>
            {fields.map(([key, label, type]) => <label key={key}>{label}<input className="input" type={type} value={g[key]} onChange={(e) => update('general', { [key]: e.target.value })} /></label>)}
            <label>Institution status<select className="select" value={g.status} onChange={(e) => update('general', { status: e.target.value })}>
              <option value="active">Active</option><option value="inactive">Inactive</option>
            </select></label>
          </div>
          <p className="text-sm">Inactive institutions pause new access requests and invitations. Existing memberships stay available.</p>
          <label className="grid gap-1">Description<textarea className="textarea w-full" maxLength={2000} value={g.description} onChange={(e) => update('general', { description: e.target.value })} /></label>
        </>}
        {category === 'Branding' && <>
          <label className="flex items-center gap-3">Workspace accent<input type="color" value={draft.branding.accent} onChange={(e) => update('branding', { accent: e.target.value })} /></label>
          <div className="settings-block">
            <img className="settings-logo-preview" src={preview} alt="Institution logo preview" />
            <label className="grid gap-1">Institution logo<input key={file?.preview ?? saved.version} className="file-input max-w-full" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
              const selected = event.target.files?.[0]
              if (!selected) return
              if (selected.size > 1048576 || !['image/png', 'image/jpeg', 'image/webp'].includes(selected.type)) {
                event.target.value = ''
                setFailure('Choose a PNG, JPEG or WebP image up to 1 MiB.')
                return
              }
              setFailure('')
              setFile({ data: selected, preview: URL.createObjectURL(selected) })
            }} /></label>
            <p className="text-sm">PNG, JPEG or WebP up to 1 MiB. Save other changes before changing the logo.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-sm btn-outline" disabled={!file || dirty} onClick={() => void changeLogo()}>Upload logo</button>
              <button type="button" className="btn btn-sm btn-ghost" disabled={!saved.hasLogo || dirty} onClick={() => void changeLogo(true)}>Remove logo</button>
              {file && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFile(null)}>Discard preview</button>}
            </div>
          </div>
        </>}
        {category === 'Regional' && <>
          <div className="settings-grid">
            <label>Time zone<input className="input" required maxLength={64} placeholder="Asia/Kolkata" value={r.timezone} onChange={(e) => update('regional', { timezone: e.target.value })} /></label>
            <label>Date format<select className="select" value={r.dateFormat} onChange={(e) => update('regional', { dateFormat: e.target.value })}><option value="iso">YYYY-MM-DD</option><option value="day-first">DD/MM/YYYY</option><option value="month-first">MM/DD/YYYY</option></select></label>
            <label>Time format<select className="select" value={r.timeFormat} onChange={(e) => update('regional', { timeFormat: e.target.value })}><option value="24h">24-hour</option><option value="12h">12-hour</option></select></label>
            <label>Opens at<input className="input" type="time" value={r.opensAt?.slice(0, 5) ?? ''} onChange={(e) => update('regional', { opensAt: e.target.value || null })} /></label>
            <label>Closes at<input className="input" type="time" value={r.closesAt?.slice(0, 5) ?? ''} onChange={(e) => update('regional', { closesAt: e.target.value || null })} /></label>
          </div>
          <fieldset className="settings-block"><legend>Working days</legend><div className="flex flex-wrap gap-3">
            {days.map((day) => <label className="flex items-center gap-1 capitalize" key={day}><input type="checkbox" className="checkbox checkbox-sm" checked={r.workingDays.includes(day)} onChange={(e) => update('regional', {
              workingDays: e.target.checked ? [...r.workingDays, day] : r.workingDays.filter((item) => item !== day),
            })} /> {day}</label>)}
          </div></fieldset>
        </>}
        {category === 'Academic' && <AcademicSettings value={draft.academic} change={(change) => update('academic', change)} />}
        {category === 'Membership' && <>
          <label className="flex items-center gap-2"><input type="checkbox" className="checkbox checkbox-sm" checked={m.accessRequestsEnabled} onChange={(e) => update('membership', { accessRequestsEnabled: e.target.checked })} /> Accept access requests</label>
          <p className="text-sm">Account activation requires an invitation. Submitted access requests require an authorized review.</p>
          <div className="settings-grid">
            <label>Invitation expiry in hours<input className="input" type="number" required min={1} max={168} value={m.invitationHours} onChange={(e) => update('membership', { invitationHours: Number(e.target.value) })} /></label>
            <label>Default role for direct invitations<select className="select" value={m.defaultRole} onChange={(e) => update('membership', { defaultRole: e.target.value })}>
              {invitationRoles.map((role) => <option key={role}>{role}</option>)}
            </select></label>
          </div>
          <label className="grid gap-1">Allowed email domains<input className="input w-full" maxLength={8000} value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="example.edu, campus.example.org" /></label>
          <p className="text-sm">Leave blank to allow any domain. Separate exact domains with commas.</p>
        </>}
      </fieldset>
      {editable && <footer className="flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save settings'}</button>
        <button type="button" className="btn btn-ghost" disabled={busy || !unsaved} onClick={() => {
          if (window.confirm('Discard your pending changes?')) {
            setDraft(saved.settings); setDomains(saved.settings.membership.emailDomains.join(', ')); setFile(null); setFailure('')
          }
        }}>Cancel changes</button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => {
          if (!unsaved || window.confirm('Discard your changes and reload settings?')) onReload()
        }}>Reload</button>
        {unsaved && <span className="text-sm" role="status">Unsaved changes</span>}
      </footer>}
    </form>
    <dialog ref={saveDialog} className="dashboard-member-dialog settings-save-dialog"
      aria-labelledby="save-settings-title" aria-describedby="save-settings-description">
      <div className="settings-save-icon"><LuSave aria-hidden="true" /></div>
      <h2 id="save-settings-title">Save campus settings?</h2>
      <p id="save-settings-description">Apply your pending changes to {saved.settings.general.name}.</p>
      <form method="dialog" className="settings-save-actions" onSubmit={(event) => {
        if (event.nativeEvent.submitter instanceof HTMLButtonElement && event.nativeEvent.submitter.value === 'save') {
          event.preventDefault()
          saveDialog.current?.close()
          void save()
        }
      }}>
        <button className="btn btn-outline" value="cancel" autoFocus>Keep editing</button>
        <button className="btn btn-primary" value="save">Save changes</button>
      </form>
    </dialog>
  </section>
}
