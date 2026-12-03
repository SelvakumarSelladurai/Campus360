import { z } from 'zod'

export const departmentSchema = z.object({
  id: z.number(), institution_id: z.number(), version: z.number(),
  name: z.string(), code: z.string(), description: z.string(), email: z.string(), phone: z.string(),
  established_on: z.string().nullable(), status: z.enum(['active', 'inactive', 'archived']),
  created_at: z.number(), updated_at: z.number(), headAssignmentId: z.number().nullable(), headName: z.string().nullable(),
  facultyCount: z.number(), staffCount: z.number(),
})
export type Department = z.infer<typeof departmentSchema>

export const directorySchema = z.object({
  institutionId: z.number(),
  total: z.number(),
  stats: z.object({ total: z.number(), active: z.number(), inactive: z.number(), archived: z.number(),
    withHead: z.number(), withoutHead: z.number() }),
  items: z.array(departmentSchema),
  distribution: z.array(z.object({ id: z.number(), name: z.string(), facultyCount: z.number() })),
})

const history = z.object({
  id: z.number(), name: z.string(), startedAt: z.number(), endedAt: z.number().nullable(),
})
export const detailSchema = z.object({
  department: departmentSchema,
  assignmentCount: z.number(),
  assignments: z.array(history.extend({ role: z.string(), userId: z.number(), available: z.number() })),
  heads: z.array(history),
  previousAssignments: z.array(history),
  events: z.array(z.object({ id: z.number(), actorId: z.number().nullable(), action: z.string(), createdAt: z.number() })),
})
export const candidateSchema = z.array(z.object({ id: z.number(), name: z.string(), role: z.string() }))
