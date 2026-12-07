import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { can } from '../auth/permissions'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { FacultyForm } from '../faculty/faculty-forms'
import { StudentDialog, StudentLoad } from '../students/student-fields'
import { activities, base, checkResult, detail, path, write, type Equipment, type Room, type Scope } from './resource-data'
import { PageButtons } from './resource-directory'
import { AvailabilityFields, EquipmentFields, ResourceChoice, RoomDialog, weekdays } from './resource-forms'

type Mode = 'profile' | 'eligibility' | 'equipment' | 'availability' | 'maintenance' | 'archive' | 'check'

export function ResourceDetails({ institutionId, permissions, id }: Scope & { id: string }) {
  const [page, setPage] = useState(1)
  const [mode, setMode] = useState<Mode>()
  const [cancel, setCancel] = useState<number>()
  const [notice, setNotice] = useState('')
  const { data, error, reload } = useWorkspaceData(path(`rooms/${id}?page=${page}`), detail)
  if (!data) return <StudentLoad error={error} reload={reload} label="room details" />
  if (data.institutionId !== institutionId) return <p role="alert">The institution changed. Reload the workspace.</p>
  const { room, maintenance, timezone } = data
  const edit = can(permissions, 'resources:read') && room.status !== 'archived'
  const canEdit = (action: string) => edit && can(permissions, `resources:${action}`)
  const saved = (message: string) => { setMode(undefined); setCancel(undefined); setNotice(message); setPage(1); reload() }
  return <div className="grid gap-4 min-w-0">
    <Panel title={room.name} actions={<>
      {canEdit('manage_rooms') && <button className="btn btn-sm btn-outline" onClick={() => setMode('profile')}>Edit room</button>}
      {room.status !== 'archived' && <button className="btn btn-sm btn-outline" onClick={() => setMode('check')}>Check suitability</button>}
      {room.status === 'inactive' && canEdit('archive') && <button className="btn btn-sm btn-outline" onClick={() => setMode('archive')}>Archive room</button>}
    </>}>
      <Link className="text-link w-fit" to={`${base}/rooms`}>Back to room directory</Link>
      {notice && <p className="student-notice" role="status">{notice}</p>}
      <dl className="settings-grid">
        <div><dt>Room number</dt><dd>{room.number}</dd></div><div><dt>Location</dt><dd>{room.building} · {room.floor}</dd></div>
        <div><dt>Room type</dt><dd>{room.roomType}</dd></div><div><dt>Seating capacity</dt><dd>{room.capacity.toLocaleString()}</dd></div>
        <div><dt>Status</dt><dd className="capitalize">{room.status}</dd></div><div><dt>Accessibility</dt><dd className="break-words">{room.accessibility || 'None recorded'}</dd></div>
        {room.description && <div><dt>Description</dt><dd className="break-words">{room.description}</dd></div>}
      </dl>
    </Panel>
    <Panel title="Department allocation and eligibility" actions={canEdit('manage_eligibility') &&
      <button className="btn btn-sm btn-outline" onClick={() => setMode('eligibility')}>Edit eligibility</button>}>
      <p>{room.department ? `Dedicated to ${room.department}.` : room.allowedDepartments.length
        ? `Shared with ${room.allowedDepartments.map((item) => item.name).join(', ')}.` : 'Shared by all institution departments.'}</p>
      <p>Academic activities {room.activities.length ? room.activities.join(', ') : 'have no restrictions'}.</p>
    </Panel>
    <Panel title="Equipment" actions={canEdit('manage_equipment') &&
      <button className="btn btn-sm btn-outline" onClick={() => setMode('equipment')}>Manage equipment</button>}>
      {room.equipment.length ? <ul>{room.equipment.map((item) => <li key={item.name}>{item.name} · {item.quantity}</li>)}</ul> : <p>No equipment listed.</p>}
    </Panel>
    <Panel title="Availability" actions={canEdit('manage_availability') &&
      <button className="btn btn-sm btn-outline" onClick={() => setMode('availability')}>Manage availability</button>}>
      <p>Times use {timezone}. Date-specific windows override the recurring rules where they overlap.</p>
      {room.rules.length ? <ul>{room.rules.map((item, index) => <li key={index}>
        {item.weekday === null ? item.date : weekdays[item.weekday]} · {item.start.slice(0, 5)}–{item.end.slice(0, 5)} · {item.kind}
      </li>)}</ul> : <p>No time restrictions configured.</p>}
    </Panel>
    <Panel title="Maintenance and closures" actions={canEdit('manage_maintenance') &&
      <button className="btn btn-sm btn-outline" onClick={() => setMode('maintenance')}>Schedule maintenance or closure</button>}>
      {maintenance.length ? <div className="member-table-scroll" tabIndex={0} role="region" aria-label="Maintenance table">
        <table className="dashboard-member-table"><thead><tr><th scope="col">Period</th><th scope="col">Local time</th><th scope="col">Status</th>
          {canEdit('manage_maintenance') && <th scope="col">Actions</th>}</tr></thead>
          <tbody>{maintenance.map((row) => <tr key={row.id}>
            <td>{row.name}<br /><small className="capitalize">{row.kind}</small></td>
            <td>{row.start.replace('T', ' ')} to {row.end.replace('T', ' ')}</td>
            <td>{row.cancelledAt ? 'Cancelled' : 'Recorded'}</td>
            {canEdit('manage_maintenance') && <td>{!row.cancelledAt && <button className="btn btn-xs btn-outline" onClick={() => setCancel(row.id)}>Cancel period</button>}</td>}
          </tr>)}</tbody>
        </table>
      </div> : <p>No maintenance or closures recorded.</p>}
      {data.maintenanceTotal > 20 && <PageButtons page={page} total={data.maintenanceTotal} move={setPage} />}
    </Panel>
    {mode === 'profile' && <RoomDialog current={room} cancel={() => setMode(undefined)} done={() => saved('Room saved.')} />}
    {mode === 'eligibility' && <EligibilityDialog room={room} cancel={() => setMode(undefined)} done={() => saved('Room eligibility saved.')} />}
    {mode === 'equipment' && <EquipmentDialog room={room} cancel={() => setMode(undefined)} done={() => saved('Equipment saved.')} />}
    {mode === 'availability' && <AvailabilityDialog room={room} timezone={timezone} cancel={() => setMode(undefined)} done={() => saved('Availability saved.')} />}
    {mode === 'maintenance' && <MaintenanceDialog room={room} timezone={timezone} cancel={() => setMode(undefined)} done={() => saved('Maintenance period saved.')} />}
    {mode === 'check' && <CheckDialog room={room} timezone={timezone} scoped={!can(permissions, 'resources:read')} close={() => setMode(undefined)} />}
    {mode === 'archive' && <FacultyForm title="Archive this room?" action="Confirm archive" cancel={() => setMode(undefined)}
      submit={() => write(`rooms/${id}/archive`, 'POST', { version: room.version })} done={() => saved('Room archived.')}>
      <p>The room and its maintenance history will remain visible.</p>
    </FacultyForm>}
    {cancel && <FacultyForm title="Cancel this maintenance period?" action="Confirm cancellation" cancel={() => setCancel(undefined)}
      submit={() => write(`rooms/${id}/maintenance/${cancel}/cancel`, 'POST', { version: room.version })} done={() => saved('Maintenance period cancelled.')}>
      <p>The cancelled period will remain in the room’s history.</p>
    </FacultyForm>}
  </div>
}

function Panel({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="dashboard-panel dashboard-message grid gap-3 min-w-0" aria-label={title}>
    <div className="flex flex-wrap justify-between gap-2"><h2 className="font-semibold break-words">{title}</h2><div className="flex flex-wrap gap-2">{actions}</div></div>
    {children}
  </section>
}

type Editor = { room: Room; done: () => void; cancel: () => void }

function EligibilityDialog({ room, done, cancel }: Editor) {
  const [dedicated, setDedicated] = useState(!!room.departmentId)
  const [owner, setOwner] = useState(room.departmentId ? String(room.departmentId) : '')
  const [selection, setSelection] = useState({ id: '', name: '' })
  const [allowed, setAllowed] = useState(room.allowedDepartments)
  const [selected, setSelected] = useState(room.activities)
  return <FacultyForm title="Edit room eligibility" cancel={cancel} done={done} submit={() => {
    if (dedicated && !owner) throw new Error('Choose the dedicated department.')
    return write(`rooms/${room.id}/eligibility`, 'PUT', { version: room.version, departmentId: dedicated ? Number(owner) : null,
      allowedDepartments: dedicated ? [] : allowed.map((item) => item.id), activities: selected })
  }}>
    <label>Allocation<select className="select" value={dedicated ? 'dedicated' : 'shared'} onChange={(event) => setDedicated(event.currentTarget.value === 'dedicated')}>
      <option value="shared">Shared</option><option value="dedicated">Dedicated</option></select></label>
    {dedicated ? <ResourceChoice kind="departments" label="Dedicated department" value={owner} onChange={setOwner} required />
      : <fieldset className="settings-block"><legend>Eligible departments</legend><p>Leave the list empty to allow every institution department.</p>
        <ResourceChoice kind="departments" label="Department to allow" value={selection.id} onChange={(id, name) => setSelection({ id, name: name ?? '' })} />
        <button className="btn btn-sm w-fit" type="button" disabled={!selection.id || allowed.length >= 100 || allowed.some((item) => item.id === Number(selection.id))}
          onClick={() => { setAllowed([...allowed, { id: Number(selection.id), name: selection.name }]); setSelection({ id: '', name: '' }) }}>Allow department</button>
        <ul>{allowed.map((item) => <li key={item.id} className="flex flex-wrap gap-2 items-center">{item.name}
          <button className="btn btn-xs btn-ghost" type="button" onClick={() => setAllowed(allowed.filter((other) => other.id !== item.id))}>Remove {item.name}</button></li>)}</ul>
      </fieldset>}
    <fieldset className="settings-block"><legend>Eligible activities</legend><p>Leave all unchecked to allow every activity.</p>
      <div className="flex flex-wrap gap-3">{activities.map((activity) => <label className="flex items-center gap-2 capitalize" key={activity}>
        <input className="checkbox checkbox-sm" type="checkbox" checked={selected.includes(activity)} onChange={(event) =>
          setSelected(event.currentTarget.checked ? [...selected, activity] : selected.filter((item) => item !== activity))} />{activity}
      </label>)}</div>
    </fieldset>
  </FacultyForm>
}

function EquipmentDialog({ room, done, cancel }: Editor) {
  const [items, set] = useState(room.equipment)
  return <FacultyForm title="Manage room equipment" done={done} cancel={cancel}
    submit={() => write(`rooms/${room.id}/equipment`, 'PUT', { version: room.version, items })}><EquipmentFields items={items} set={set} /></FacultyForm>
}

function AvailabilityDialog({ room, timezone, done, cancel }: Editor & { timezone: string }) {
  const [windows, set] = useState(room.rules)
  return <FacultyForm title="Manage room availability" done={done} cancel={cancel}
    submit={() => write(`rooms/${room.id}/availability`, 'PUT', { version: room.version, windows })}>
    <p>Use {timezone}. A weekday with an available window opens only during its configured times. Unavailable windows close the specified times.</p>
    <AvailabilityFields items={windows} set={set} />
  </FacultyForm>
}

function MaintenanceDialog({ room, timezone, done, cancel }: Editor & { timezone: string }) {
  const [kind, setKind] = useState('maintenance')
  const [name, setName] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  return <FacultyForm title="Schedule maintenance or closure" done={done} cancel={cancel}
    submit={() => write(`rooms/${room.id}/maintenance`, 'POST', { version: room.version, kind, name, start, end })}>
    <p>Use local times in {timezone}. This period takes precedence over availability windows.</p>
    <div className="settings-grid">
      <label>Kind<select className="select" value={kind} onChange={(event) => setKind(event.currentTarget.value)}>
        <option value="maintenance">Maintenance</option><option value="closure">Temporary closure</option></select></label>
      <label>Reason<input className="input" required maxLength={160} value={name} onChange={(event) => setName(event.currentTarget.value)} /></label>
      <label>Starts<input className="input" type="datetime-local" required value={start} onChange={(event) => setStart(event.currentTarget.value)} /></label>
      <label>Ends<input className="input" type="datetime-local" required value={end} min={start || undefined} onChange={(event) => setEnd(event.currentTarget.value)} /></label>
    </div>
  </FacultyForm>
}

function CheckDialog({ room, timezone, scoped, close }: { room: Room; timezone: string; scoped: boolean; close: () => void }) {
  const [department, setDepartment] = useState(room.departmentId ? String(room.departmentId) : '')
  const [activity, setActivity] = useState('lecture')
  const [minimum, setMinimum] = useState(1)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [items, setItems] = useState<Equipment[]>([])
  const [result, setResult] = useState<ReturnType<typeof checkResult.parse>>()
  return <StudentDialog title="Check room suitability" onClose={close}>
    <FacultyForm action="Check room" cancel={close} done={(response) => setResult(checkResult.parse(response))}
      submit={() => { setResult(undefined); return write(`rooms/${room.id}/check`, 'POST', {
        departmentId: department ? Number(department) : null, activity, minimumCapacity: minimum, start, end, equipment: items,
      }) }}>
      <p>Compare a time in {timezone} with current room rules and closures.</p>
      <div className="settings-grid">
        <ResourceChoice kind="departments" label="Requesting department" value={department} onChange={setDepartment} required={scoped} />
        <label>Academic activity<select className="select capitalize" value={activity} onChange={(event) => setActivity(event.currentTarget.value)}>
          {activities.map((name) => <option key={name}>{name}</option>)}</select></label>
        <label>Minimum seats<input className="input" type="number" required min={1} max={50000} value={minimum || ''}
          onChange={(event) => setMinimum(Number(event.currentTarget.value))} /></label>
        <label>Starts<input className="input" type="datetime-local" required value={start} onChange={(event) => setStart(event.currentTarget.value)} /></label>
        <label>Ends<input className="input" type="datetime-local" required value={end} min={start || undefined} onChange={(event) => setEnd(event.currentTarget.value)} /></label>
      </div>
      <EquipmentFields items={items} set={setItems} />
      {result && <div className="settings-block" role="status">{result.eligible ? <p>The room meets these requirements.</p>
        : <ul>{result.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}</div>}
    </FacultyForm>
  </StudentDialog>
}
