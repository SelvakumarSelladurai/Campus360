import { useParams } from 'react-router'
import { can } from '../auth/permissions'
import type { Scope } from './faculty-data'
import { FacultyDetails } from './faculty-details'
import { FacultyDirectory } from './faculty-directory'
import { Onboarding } from './faculty-forms'
import { FacultyOfferings } from './faculty-offerings'

export type FacultyView = 'faculty' | 'faculty-detail' | 'faculty-onboard' | 'faculty-offerings' | 'faculty-portal'

export default function FacultyPage({ view, ...scope }: Scope & { view: FacultyView }) {
  const { facultyId } = useParams()
  if (view === 'faculty') return <FacultyDirectory {...scope} />
  if (view === 'faculty-offerings') return <FacultyOfferings {...scope} />
  if (view === 'faculty-onboard') return can(scope.permissions, 'faculty:read') && can(scope.permissions, 'faculty:create')
    ? <Onboarding /> : <p className="dashboard-message" role="alert">Your role does not grant faculty onboarding access.</p>
  return <FacultyDetails key={facultyId ?? 'portal'} id={facultyId} portal={view === 'faculty-portal'} {...scope} />
}
