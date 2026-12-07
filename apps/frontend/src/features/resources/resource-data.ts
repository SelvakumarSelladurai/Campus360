import { z } from 'zod'
import { workspaceRequest } from '../dashboard/roles.api'

export const base = '/workspace/academic/resources'
export const path = (suffix: string) => `resources/${suffix}`
export const write = (suffix: string, method: 'POST' | 'PUT', data: unknown) => workspaceRequest(path(suffix), {
  method, body: JSON.stringify(data),
})
export const settings = z.object({ version: z.number(), types: z.array(z.string()) })
export const roomStatus = z.enum(['operational', 'inactive', 'archived'])
export const activities = ['lecture', 'laboratory', 'seminar', 'assessment', 'event'] as const
export const summary = z.object({
  id: z.number(), version: z.number(), number: z.string(), name: z.string(), roomType: z.string(),
  capacity: z.number(), status: roomStatus, buildingId: z.number(), building: z.string(),
  floorId: z.number(), floor: z.string(), departmentId: z.number().nullable(), department: z.string().nullable(),
})
export const equipment = z.object({ name: z.string(), quantity: z.number() })
export const window = z.object({
  weekday: z.number().nullable(), date: z.string().nullable(), kind: z.enum(['available', 'unavailable']), start: z.string(), end: z.string(),
})
export const period = z.object({
  id: z.number(), kind: z.enum(['maintenance', 'closure']), name: z.string(), start: z.string(), end: z.string(), cancelledAt: z.number().nullable(),
})
export const rooms = z.object({ institutionId: z.number(), items: z.array(summary), total: z.number() })
export const facilities = z.object({ institutionId: z.number(), total: z.number(), items: z.array(z.object({
  id: z.number(), code: z.string(), name: z.string(), version: z.number(), description: z.string().optional(),
  level: z.number().optional(), buildingId: z.number().optional(), building: z.string().optional(),
})) })
export const detail = z.object({
  institutionId: z.number(), timezone: z.string(), maintenanceTotal: z.number(), maintenance: z.array(period),
  room: summary.extend({
    description: z.string(), accessibility: z.string(), activities: z.array(z.enum(activities)), equipment: z.array(equipment),
    rules: z.array(window), allowedDepartments: z.array(z.object({ id: z.number(), name: z.string() })),
  }),
})
export const overview = z.object({
  institutionId: z.number(), timezone: z.string(),
  stats: z.object({ rooms: z.number(), operational: z.number(), inactive: z.number(), archived: z.number(),
    seats: z.number(), buildings: z.number(), temporarilyClosed: z.number() }),
  distribution: z.array(z.object({ label: z.string(), count: z.number() })),
})
export const checkResult = z.object({ eligible: z.boolean(), reasons: z.array(z.string()) })
export type Scope = { institutionId: number; permissions: readonly string[] }
export type Room = z.infer<typeof detail>['room']
export type Facility = z.infer<typeof facilities>['items'][number]
export type Window = z.infer<typeof window>
export type Equipment = z.infer<typeof equipment>
