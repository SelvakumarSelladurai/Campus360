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
