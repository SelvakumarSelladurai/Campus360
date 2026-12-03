export const workspacePermissions = {
  overview: 'dashboard:read',
  settings: 'settings:read',
  academic: 'academic:read',
  students: 'students:read',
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
    || ((view === 'students' || view === 'student-detail') && can(permissions, 'students:read_assigned'))
    || (view === 'academic' && can(permissions, 'academic:read_assigned'))
    || ((view === 'departments' || view === 'department-detail') && can(permissions, 'departments:read_assigned'))
}
