import assert from 'node:assert/strict'
import { test } from 'node:test'
import { can, workspacePermissions } from '../src/features/auth/permissions.ts'

test('workspace permissions are explicit and deny by default', () => {
  const permissions = ['members:read', 'access_requests:reject']
  assert.equal(can(permissions, workspacePermissions.members), true)
  assert.equal(can(permissions, workspacePermissions.roles), false)
  assert.equal(can(permissions, workspacePermissions.overview), false)
  assert.equal(can(permissions, workspacePermissions.requests), false)
  assert.equal(can(permissions, 'access_requests:approve'), false)
  assert.equal(can([], workspacePermissions.members), false)
})

test('assigned department access opens only department workspace views', async () => {
  const { canOpenWorkspace } = await import('../src/features/auth/permissions.ts')
  const permissions = ['departments:read_assigned']
  assert.equal(canOpenWorkspace(permissions, 'departments'), true)
  assert.equal(canOpenWorkspace(permissions, 'department-detail'), true)
  assert.equal(canOpenWorkspace(permissions, 'members'), false)
  assert.equal(can(permissions, 'departments:read'), false)
  assert.equal(can(permissions, 'departments:assign_hod'), false)
})

test('academic workspace allows institution readers and scoped department heads', async () => {
  const { canOpenWorkspace } = await import('../src/features/auth/permissions.ts')
  assert.equal(canOpenWorkspace(['academic:read'], 'academic'), true)
  assert.equal(canOpenWorkspace(['academic:read_assigned'], 'academic'), true)
  assert.equal(canOpenWorkspace(['departments:read'], 'academic'), false)
  assert.equal(canOpenWorkspace(['academic:programs_manage'], 'academic'), false)
  assert.equal(can(['academic:read_assigned'], 'academic:curricula_publish'), false)
})

test('student self access and department directory access are independent', async () => {
  const { canOpenWorkspace } = await import('../src/features/auth/permissions.ts')
  assert.equal(canOpenWorkspace(['students:read_self'], 'student-portal'), true)
  assert.equal(canOpenWorkspace(['students:read_self'], 'student-detail'), false)
  assert.equal(canOpenWorkspace(['students:read_assigned'], 'students'), true)
  assert.equal(canOpenWorkspace(['students:read_assigned'], 'student-admit'), false)
  assert.equal(canOpenWorkspace(['academic:read'], 'students'), false)
})

test('faculty portal and department-level faculty management access are independent', async () => {
  const { canOpenWorkspace } = await import('../src/features/auth/permissions.ts')
  assert.equal(canOpenWorkspace(['faculty:read_self'], 'faculty-portal'), true)
  assert.equal(canOpenWorkspace(['faculty:read_self'], 'faculty-detail'), false)
  assert.equal(canOpenWorkspace(['faculty:read_assigned'], 'faculty-offerings'), true)
  assert.equal(canOpenWorkspace(['faculty:read_assigned'], 'faculty-onboard'), false)
  assert.equal(canOpenWorkspace(['students:read'], 'faculty'), false)
})

test('resource workspace requires institution or assigned-department resource access', async () => {
  const { canOpenWorkspace } = await import('../src/features/auth/permissions.ts')
  assert.equal(canOpenWorkspace(['resources:read'], 'resources'), true)
  assert.equal(canOpenWorkspace(['resources:read_assigned'], 'resources'), true)
  assert.equal(canOpenWorkspace(['resources:manage_rooms'], 'resources'), false)
  assert.equal(canOpenWorkspace(['academic:read'], 'resources'), false)
})
