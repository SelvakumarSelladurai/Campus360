import { z } from 'zod'

const period = z.object({ name: z.string(), start: z.string(), end: z.string() })

export const institutionSettingsSchema = z.object({
  institutionId: z.number(),
  version: z.number(),
  hasLogo: z.boolean(),
  settings: z.object({
    general: z.object({
      name: z.string(), code: z.string().nullable(), institutionType: z.string(), description: z.string(),
      establishedYear: z.number().nullable(), email: z.string(), phone: z.string(), website: z.string(),
      address: z.string(), city: z.string(), region: z.string(), postalCode: z.string(), country: z.string(),
      status: z.string(),
    }),
    branding: z.object({ accent: z.string() }),
    regional: z.object({
      timezone: z.string(), dateFormat: z.string(), timeFormat: z.string(), workingDays: z.array(z.string()),
      opensAt: z.string().nullable(), closesAt: z.string().nullable(),
    }),
    academic: z.object({
      years: z.array(period.extend({ current: z.boolean(), terms: z.array(period) })),
      holidays: z.array(z.object({ name: z.string(), date: z.string() })),
    }),
    membership: z.object({
      accessRequestsEnabled: z.boolean(), invitationHours: z.number(),
      defaultRole: z.string(), emailDomains: z.array(z.string()),
    }),
  }),
})

export type SettingsSnapshot = z.infer<typeof institutionSettingsSchema>
export type Settings = SettingsSnapshot['settings']
export const logoUrl = (id: number, version: number) =>
  `${import.meta.env.VITE_API_BASE_URL || ''}/api/workspace/branding/logo?institutionId=${id}&v=${version}`
