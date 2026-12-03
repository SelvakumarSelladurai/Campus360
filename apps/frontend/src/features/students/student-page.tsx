import { useParams } from 'react-router'
import { can } from '../auth/permissions'
import { StudentAdmission } from './student-admission'
import { StudentDetails } from './student-details'
import { StudentDirectory } from './student-directory'

export default function StudentPage({ institutionId, permissions, view }: {
  institutionId: number; permissions: readonly string[]; view: 'students' | 'student-detail' | 'student-admit' | 'student-portal'
}) {
  const { studentId } = useParams()
  if (view === 'student-admit') {
    return ['students:read', 'students:create', 'students:enroll'].every((permission) => can(permissions, permission))
      ? <StudentAdmission /> : <p className="dashboard-panel dashboard-message" role="alert">Your role does not grant admission access.</p>
  }
  if (view === 'students') return <StudentDirectory institutionId={institutionId} permissions={permissions} />
  return <StudentDetails key={studentId ?? 'portal'} id={studentId} institutionId={institutionId} permissions={permissions} portal={view === 'student-portal'} />
}
