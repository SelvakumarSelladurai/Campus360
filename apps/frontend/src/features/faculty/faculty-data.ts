import { z } from 'zod'
import { workspaceRequest } from '../dashboard/roles.api'

export const base = '/workspace/academic/faculty'
export const path = (suffix = '') => suffix ? `faculty/${suffix}` : 'faculty'
export const status = z.enum(['active', 'inactive', 'archived'])
export const summary = z.object({
  id: z.number(), version: z.number(), name: z.string(), employeeNumber: z.string(), status,
  joinedOn: z.string(), departmentId: z.number(), department: z.string(), designation: z.string(), employmentType: z.string(),
  email: z.string().nullable().optional(),
})
export const profile = z.object({
  name: z.string().trim().min(1).max(160), email: z.email(), phone: z.string().regex(/^[0-9+() .-]{0,35}$/),
  designation: z.string().min(1), employmentType: z.string().min(1), qualification: z.string().max(1000),
  experienceMonths: z.number().int().min(0).max(960), workloadMinutes: z.number().int().min(60).max(3600),
})
export const windowSchema = z.object({ kind: z.enum(['available', 'unavailable']).default('unavailable'), weekday: z.number().nullable(), date: z.string().nullable(), start: z.string(), end: z.string() })
export const offering = z.object({
  id: z.number(), subject: z.string(), subjectCode: z.string(), section: z.string(), program: z.string(), batch: z.string(),
  curriculum: z.string(), department: z.string(), semester: z.number(), term: z.string(), year: z.string(), termStart: z.string(),
  termEnd: z.string(), archived: z.boolean(), departmentId: z.number(), sectionId: z.number(),
})
export const detail = z.object({
  institutionId: z.number(),
  faculty: summary.extend({
    profile: profile.nullable(), availability: z.array(windowSchema), isHead: z.boolean(),
    account: z.object({ id: z.number(), suspended: z.boolean(), archived: z.boolean(), role: z.string() }).nullable(),
  }),
  history: z.array(z.object({ department: z.string(), startsOn: z.string(), endsOn: z.string().nullable() })),
  assignments: z.array(offering.extend({ assignmentId: z.number(), weeklyMinutes: z.number(), endedAt: z.number().nullable() })),
  assignmentTotal: z.number(),
  workload: z.array(z.object({ termStart: z.string(), weeklyMinutes: z.number(), limit: z.number().nullable() })),
})
export const directory = z.object({ institutionId: z.number(), total: z.number(), items: z.array(summary) })
export const offerings = z.object({ institutionId: z.number(), total: z.number(), items: z.array(offering.extend({ assigned: z.number() })) })
export const overview = z.object({
  institutionId: z.number(), stats: z.object({ total: z.number(), active: z.number(), inactive: z.number(), archived: z.number(), unlinked: z.number(), overloaded: z.number() }),
  distribution: z.array(z.object({ label: z.string(), count: z.number() })),
})
export const options = z.object({ version: z.number(), designations: z.array(z.string()), employmentTypes: z.array(z.string()) })
export const roster = z.object({ total: z.number(), items: z.array(z.object({ name: z.string(), rollNumber: z.string() })) })
export const blank: Profile = { name: '', email: '', phone: '', designation: '', employmentType: '', qualification: '', experienceMonths: 0, workloadMinutes: 1080 }
export type Profile = z.infer<typeof profile>
export type Summary = z.infer<typeof summary>
export type Detail = z.infer<typeof detail>
export type Window = z.infer<typeof windowSchema>
export type Scope = { institutionId: number; permissions: readonly string[] }
export const mutate = (suffix: string, method: 'PUT' | 'POST', body?: unknown) => workspaceRequest(path(suffix), {
  method, body: body === undefined ? undefined : JSON.stringify(body),
})
