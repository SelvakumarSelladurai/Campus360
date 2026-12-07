import { z } from 'zod'
import { apiFetch } from '../../services/api-client'
import { workspaceRequest } from '../dashboard/roles.api'

export const studentBase = '/workspace/academic/students'
export const studentPath = (path = '') => path ? `students/${path}` : 'students'
export const studentStatus = ['active', 'inactive', 'leave', 'withdrawn', 'completed', 'graduated', 'archived'] as const
export const statusSchema = z.enum(studentStatus)
export const guardian = z.object({
  name: z.string(), relationship: z.string(), email: z.email().nullable(),
  phone: z.string(), emergency: z.boolean(), contactAllowed: z.boolean(),
})
export const profile = z.object({
  name: z.string().trim().min(1).max(160), email: z.email(),
  phone: z.string().regex(/^[0-9+() .-]{0,35}$/), address: z.string().max(500),
  guardians: z.array(guardian).max(5),
})
export const placement = z.object({
  sectionId: z.number().int().positive(), semester: z.number().int().min(1).max(24),
  termStart: z.iso.date(), effectiveOn: z.iso.date(),
  rollNumber: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/),
})
export const studentListItem = z.object({
  id: z.number(), version: z.number(), name: z.string(), studentNumber: z.string(), registrationNumber: z.string(), rollNumber: z.string(),
  admittedOn: z.string(), status: statusSchema, semester: z.number(), sectionId: z.number(),
  programId: z.number(), batchId: z.number(), departmentId: z.number(),
  program: z.string(), section: z.string(), department: z.string(), batch: z.string(),
  email: z.string().nullable().optional(),
})
const enrollment = z.object({
  department: z.string(), program: z.string(), batch: z.string(), curriculum: z.string(), section: z.string(),
  academicYear: z.string(), term: z.string(), revision: z.number(), semesterName: z.string(), semester: z.number(),
  sectionId: z.number(), termStart: z.string(), rollNumber: z.string(), startsOn: z.string(), endsOn: z.string().nullable(),
})
const activity = z.object({ action: z.string(), effectiveOn: z.string(), recordedAt: z.number() })
export const detailSchema = z.object({
  institutionId: z.number(),
  student: studentListItem.extend({
    version: z.number(), admissionNumber: z.string().nullable(), profile: profile.nullable(),
    account: z.object({ id: z.number(), email: z.string(), role: z.string(), suspended: z.boolean(), archived: z.boolean() }).nullable(),
  }),
  history: z.array(enrollment), historyTotal: z.number(), activity: z.array(activity),
})
export const listSchema = z.object({ institutionId: z.number(), total: z.number(), items: z.array(studentListItem) })
export const overviewSchema = z.object({
  institutionId: z.number(),
  stats: z.object({ total: z.number(), active: z.number(), graduated: z.number(), withdrawn: z.number(), inactive: z.number(), newAdmissions: z.number(), unlinked: z.number() }),
  distribution: z.record(z.string(), z.array(z.object({ label: z.string(), count: z.number() }))),
  recent: z.array(studentListItem),
})
export const choiceSchema = z.object({
  total: z.number(), items: z.array(z.object({ id: z.union([z.number(), z.string()]), name: z.string(), status: z.string().optional(), code: z.string().optional(), building: z.string().optional() })),
})
export const importSchema = z.object({
  rows: z.number(), imported: z.number(), alreadyImported: z.boolean(),
  errors: z.array(z.object({ row: z.number(), message: z.string() })),
})
export const portalCalendar = z.object({
  institutionId: z.number(), workingDays: z.array(z.string()), items: z.array(z.object({
    name: z.string(), start: z.string(), end: z.string(), category: z.string(),
  })),
})
export type Profile = z.infer<typeof profile>
export type Placement = z.infer<typeof placement>
export type ListItem = z.infer<typeof studentListItem>
export type Detail = z.infer<typeof detailSchema>
export type ChoiceKind = 'departments' | 'programs' | 'batches' | 'sections' | 'terms'
export const codePattern = '[A-Za-z0-9][A-Za-z0-9._\\-]{0,29}'
export const blankProfile: Profile = { name: '', email: '', phone: '', address: '', guardians: [] }
export const localDate = (date = new Date()) => [
  date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'),
].join('-')
export const blankPlacement = (): Placement => ({ sectionId: 0, semester: 1, termStart: '', effectiveOn: localDate(), rollNumber: '' })

export const changeStudent = (path: string, method: 'POST' | 'PUT', data?: unknown) => workspaceRequest(studentPath(path), {
  method, body: data === undefined ? undefined : JSON.stringify(data),
})

export async function downloadStudentCsv(path: 'import-template' | 'export', name: string, resource = 'students') {
  const response = await apiFetch(`api/workspace/${resource}/${path}`, { credentials: 'include', cache: 'no-store' })
  if (!response.ok) throw new Error('The CSV download could not be completed.')
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
