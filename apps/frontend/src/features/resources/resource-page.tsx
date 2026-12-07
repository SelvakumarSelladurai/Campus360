import { NavLink, useParams } from 'react-router'
import { can } from '../auth/permissions'
import { base, type Scope } from './resource-data'
import { ResourceDetails } from './resource-details'
import { FacilitiesPage, ResourceOverview, RoomDirectory } from './resource-directory'

export default function ResourcePage(scope: Scope) {
  const { section, roomId } = useParams()
  const global = can(scope.permissions, 'resources:read')
  const links = [
    { label: 'Resource Overview', to: base },
    ...(global ? [{ label: 'Buildings and Floors', to: `${base}/facilities` }] : []),
    { label: 'Classrooms and Laboratories', to: `${base}/rooms` },
  ]
  return <div className="grid gap-4 min-w-0">
    <nav className="dashboard-panel dashboard-message flex flex-wrap gap-2" aria-label="Resource management">
      {links.map((item) => <NavLink key={item.to} to={item.to} end={item.to === base}
        className={({ isActive }) => `btn btn-sm ${isActive ? 'btn-primary' : 'btn-ghost'}`}>{item.label}</NavLink>)}
    </nav>
    {roomId ? <ResourceDetails key={roomId} id={roomId} {...scope} /> : !section ? <ResourceOverview {...scope} />
      : section === 'rooms' ? <RoomDirectory {...scope} /> : section === 'facilities' && global ? <FacilitiesPage {...scope} />
        : <p className="dashboard-message" role="alert">This resource page is unavailable.</p>}
  </div>
}
