import { useState } from 'react'
import { z } from 'zod'
import { useWorkspaceData } from '../dashboard/use-workspace-data'
import { FacultyForm } from '../faculty/faculty-forms'
import { codePattern, localDate } from '../students/student-data'
import { StudentChoices, StudentLoad } from '../students/student-fields'
import { path, settings, write, type Equipment, type Facility, type Room, type Window } from './resource-data'

export function ResourceChoice(props: Omit<Parameters<typeof StudentChoices>[0], 'endpoint' | 'describe'>) {
  return <StudentChoices {...props} endpoint={(suffix) => path(suffix.replace('choices/', 'facilities/'))}
    describe={(item) => [item.building, item.name, item.code, `#${item.id}`].filter(Boolean).join(' · ')} />
}

export function FacilityDialog({ kind, current, building, done, cancel }: {
  kind: 'buildings' | 'floors'; current?: Facility; building?: string; done: () => void; cancel: () => void
}) {
  const [parent, setParent] = useState(building ?? '')
  const [code, setCode] = useState(current?.code ?? '')
  const [name, setName] = useState(current?.name ?? '')
  const [description, setDescription] = useState(current?.description ?? '')
  const [level, setLevel] = useState(current?.level ?? 0)
  const floor = kind === 'floors'
  const target = current ? `${kind}/${current.id}` : floor ? `buildings/${parent}/floors` : kind
  return <FacultyForm title={`${current ? 'Edit' : 'Create'} ${floor ? 'floor' : 'building'}`} cancel={cancel} done={done}
    submit={() => write(target, current ? 'PUT' : 'POST', {
      code, name, ...(floor ? { level } : { description }), ...(current ? { version: current.version } : {}),
    })}>
    <div className="settings-grid">
      {floor && !current && <ResourceChoice kind="buildings" label="Building" value={parent} onChange={setParent} required />}
      <label>Code<input className="input" required pattern={codePattern} maxLength={30} value={code} onChange={(event) => setCode(event.currentTarget.value)} /></label>
      <label>Name<input className="input" required maxLength={160} value={name} onChange={(event) => setName(event.currentTarget.value)} /></label>
      {floor ? <label>Floor level<input className="input" type="number" min={-20} max={200} required value={level} onChange={(event) => setLevel(Number(event.currentTarget.value))} /></label>
        : <label>Description<textarea className="textarea" maxLength={1000} value={description} onChange={(event) => setDescription(event.currentTarget.value)} /></label>}
    </div>
  </FacultyForm>
}

export function RoomDialog({ current, done, cancel }: { current?: Room; done: (id: number) => void; cancel: () => void }) {
  const [floor, setFloor] = useState(current ? String(current.floorId) : '')
  const [number, setNumber] = useState(current?.number ?? '')
  const [name, setName] = useState(current?.name ?? '')
  const [type, setType] = useState(current?.roomType ?? '')
  const [capacity, setCapacity] = useState(current?.capacity ?? 30)
  const [status, setStatus] = useState(current?.status === 'inactive' ? 'inactive' : 'operational')
  const [accessibility, setAccessibility] = useState(current?.accessibility ?? '')
  const [description, setDescription] = useState(current?.description ?? '')
  const { data, error, reload } = useWorkspaceData(path('types'), settings)
  return <FacultyForm title={current ? 'Edit room' : 'Create room'} cancel={cancel}
    done={(value) => done(z.object({ id: z.number() }).parse(value).id)}
    submit={() => write(current ? `rooms/${current.id}` : 'rooms', current ? 'PUT' : 'POST', {
      floorId: Number(floor), number, name, roomType: type, capacity, status, accessibility, description,
      ...(current ? { version: current.version } : {}),
    })}>
    {!data && <StudentLoad error={error} reload={reload} label="room types" />}
    <div className="settings-grid">
      <ResourceChoice kind="floors" label="Floor" value={floor} onChange={setFloor} required />
      <label>Room number<input className="input" required pattern={codePattern} maxLength={30} value={number} onChange={(event) => setNumber(event.currentTarget.value)} /></label>
      <label>Name<input className="input" required maxLength={160} value={name} onChange={(event) => setName(event.currentTarget.value)} /></label>
      <label>Room type<select className="select" required value={type} onChange={(event) => setType(event.currentTarget.value)}>
        <option value="">Select a room type</option>
        {!!type && !data?.types.includes(type) && <option>{type}</option>}
        {data?.types.map((item) => <option key={item}>{item}</option>)}
      </select></label>
      <label>Seating capacity<input className="input" type="number" min={1} max={50000} required value={capacity || ''}
        onChange={(event) => setCapacity(Number(event.currentTarget.value))} /></label>
      <label>Status<select className="select" value={status} onChange={(event) => setStatus(event.currentTarget.value)}>
        <option value="operational">Operational</option><option value="inactive">Inactive</option></select></label>
      <label>Accessibility features<textarea className="textarea" maxLength={1000} value={accessibility} onChange={(event) => setAccessibility(event.currentTarget.value)} /></label>
      <label>Description<textarea className="textarea" maxLength={1000} value={description} onChange={(event) => setDescription(event.currentTarget.value)} /></label>
    </div>
  </FacultyForm>
}

export function EquipmentFields({ items, set }: { items: Equipment[]; set: (items: Equipment[]) => void }) {
  return <fieldset className="settings-block">
    <legend>Equipment</legend>
    {items.map((item, index) => {
      const change = (patch: Partial<Equipment>) => set(items.map((old, i) => i === index ? { ...old, ...patch } : old))
      return <fieldset key={index} className="settings-block"><legend>Item {index + 1}</legend>
        <div className="settings-grid">
          <label>Equipment name<input className="input" required maxLength={160} value={item.name} onChange={(event) => change({ name: event.currentTarget.value })} /></label>
          <label>Quantity<input className="input" type="number" required min={1} max={10000} value={item.quantity || ''} onChange={(event) => change({ quantity: Number(event.currentTarget.value) })} /></label>
        </div>
        <button className="btn btn-sm btn-ghost w-fit" type="button" onClick={() => set(items.filter((_, i) => index !== i))}>Remove item</button>
      </fieldset>
    })}
    <button className="btn btn-sm btn-outline w-fit" type="button" disabled={items.length >= 50} onClick={() => set([...items, { name: '', quantity: 1 }])}>Add equipment</button>
  </fieldset>
}

export const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
export function AvailabilityFields({ items, set }: { items: Window[]; set: (items: Window[]) => void }) {
  return <fieldset className="settings-block"><legend>Availability windows</legend>
    {items.map((item, index) => {
      const change = (patch: Partial<Window>) => set(items.map((old, i) => i === index ? { ...old, ...patch } : old))
      return <fieldset key={index} className="settings-block"><legend>Window {index + 1}</legend>
        <div className="settings-grid">
          <label>Repeat<select className="select" value={item.weekday === null ? 'date' : 'weekly'} onChange={(event) =>
            change(event.currentTarget.value === 'date' ? { weekday: null, date: localDate() } : { date: null, weekday: 0 })}>
            <option value="weekly">Weekly</option><option value="date">Specific date</option>
          </select></label>
          {item.weekday === null ? <label>Date<input className="input" type="date" required value={item.date ?? ''}
            onChange={(event) => change({ date: event.currentTarget.value })} /></label> :
            <label>Weekday<select className="select" value={item.weekday} onChange={(event) => change({ weekday: Number(event.currentTarget.value) })}>
              {weekdays.map((day, i) => <option value={i} key={day}>{day}</option>)}</select></label>}
          <label>Availability<select className="select" value={item.kind} onChange={(event) =>
            change({ kind: event.currentTarget.value === 'available' ? 'available' : 'unavailable' })}>
            <option value="available">Available</option><option value="unavailable">Unavailable</option>
          </select></label>
          <label>Start time<input className="input" type="time" required value={item.start.slice(0, 5)} onChange={(event) => change({ start: event.currentTarget.value })} /></label>
          <label>End time<input className="input" type="time" required value={item.end.slice(0, 5)} onChange={(event) => change({ end: event.currentTarget.value })} /></label>
        </div>
        <button className="btn btn-sm btn-ghost w-fit" type="button" onClick={() => set(items.filter((_, i) => index !== i))}>Remove window</button>
      </fieldset>
    })}
    <button className="btn btn-sm btn-outline w-fit" type="button" disabled={items.length >= 100} onClick={() => set([...items, {
      weekday: 0, date: null, kind: 'available', start: '09:00', end: '17:00',
    }])}>Add window</button>
  </fieldset>
}
