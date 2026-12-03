import { z } from 'zod'
import { apiFetch } from '../../services/api-client'

export const roleCatalog = z.object({
  catalog: z.array(z.object({ id: z.string(), description: z.string(), delegatable: z.boolean() })),
  roles: z.array(z.object({
    id: z.string(), name: z.string(), description: z.string(), system: z.boolean(),
    members: z.number(), version: z.number(), permissions: z.array(z.string()),
  })),
})
export const auditSchema = z.array(z.object({
  id: z.number(), actor_id: z.number().nullable(), action: z.string(),
  resource: z.string(), created_at: z.number(), details: z.record(z.string(), z.unknown()),
}))
export type RoleCatalog = z.infer<typeof roleCatalog>

export async function workspaceRequest(path: string, options: RequestInit = {}) {
  const response = await apiFetch(`api/workspace/${path}`, {
    ...options, credentials: 'include', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
  })
  if (response.status === 401) {
    window.location.assign('/login')
    throw new Error('Your session has ended.')
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(typeof data?.detail === 'string' ? data.detail : 'The request could not be completed.')
  }
  return response.status === 204 ? null : response.json()
}
