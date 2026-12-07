export const workspacePermissions = {
  overview: 'dashboard:read',
  settings: 'settings:read',
  academic: 'academic:read',
  resources: 'resources:read',
  students: 'students:read',
  faculty: 'faculty:read',
  'faculty-detail': 'faculty:read',
  'faculty-offerings': 'faculty:read',
  'faculty-onboard': 'faculty:create',
  'faculty-portal': 'faculty:read_self',
  'student-detail': 'students:read',
  'student-admit': 'students:create',
  'student-portal': 'students:read_self',
  departments: 'departments:read',
  'department-detail': 'departments:read',
  members: 'members:read',
  'member-detail': 'members:read',
  invitations: 'members:invite',
  roles: 'roles:manage',
  audit: 'audit_logs:read',
  requests: 'access_requests:read',
} as const

export type WorkspaceView = keyof typeof workspacePermissions

export function can(permissions: readonly string[], permission: string) {
  return permissions.includes(permission)
}

export function canOpenWorkspace(permissions: readonly string[], view: WorkspaceView) {
  return can(permissions, workspacePermissions[view])
    || ((view === 'faculty' || view === 'faculty-detail' || view === 'faculty-offerings') && can(permissions, 'faculty:read_assigned'))
    || ((view === 'students' || view === 'student-detail') && can(permissions, 'students:read_assigned'))
    || (view === 'resources' && can(permissions, 'resources:read_assigned'))
    || (view === 'academic' && can(permissions, 'academic:read_assigned'))
    || ((view === 'departments' || view === 'department-detail') && can(permissions, 'departments:read_assigned'))
}
