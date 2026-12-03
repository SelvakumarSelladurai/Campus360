import { z } from 'zod'
import { apiFetch } from '../../services/api-client'

const count = z.number().int().nonnegative()
const dashboardSchema = z.object({
  institutionId: z.number().int().positive(),
  memberCount: count,
  activeDepartmentCount: count.nullable(),
  activeMemberCount: count,
  suspendedMemberCount: count,
  unknownJoinDates: count,
  memberGrowth: z.array(z.object({ date: count, count })).length(60),
  openRequestCount: count,
  approvedRequestCount: count,
  failedRequestCount: count,
  requestActivity: z.array(z.object({ date: count, statuses: z.record(z.string(), count) })).length(60),
  roles: z.array(z.object({ role: z.string(), count })),
  recentRequests: z.array(z.object({
    id: z.number().int().positive(),
    name: z.string(),
    email: z.string(),
    createdAt: count,
    status: z.enum(['pending', 'sending', 'failed', 'approved', 'declined']),
  })),
})

export type DashboardOverview = z.infer<typeof dashboardSchema>

export async function getDashboard(institutionId: number, signal: AbortSignal) {
  const response = await apiFetch('api/workspace/dashboard', {
    credentials: 'include',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  })
  if (response.status === 401) return { status: 'sign-in' } as const
  if (response.status === 403) return { status: 'denied' } as const
  if (!response.ok) throw new Error('Dashboard request failed')
  const parsed = dashboardSchema.safeParse(await response.json())
  if (!parsed.success) throw new Error('Invalid dashboard response')
  if (parsed.data.institutionId !== institutionId) return { status: 'denied' } as const
  return { status: 'ready', overview: parsed.data } as const
}
