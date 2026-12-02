export const workspacePermissions = {
  overview: 'dashboard:read',
  settings: 'settings:read',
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
