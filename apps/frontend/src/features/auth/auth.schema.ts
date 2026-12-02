import { z } from 'zod'

export const emailSchema = z.object({
  email: z.string().trim().min(1, 'Enter your institutional email.').max(254, 'Use 254 characters or fewer.').pipe(
    z.email('Enter a valid email address.'),
  ),
})

export const loginSchema = emailSchema.extend({
  password: z.string().min(1, 'Enter your password.'),
})

const newPasswordSchema = z.string().min(15, 'Use at least 15 characters.').max(128, 'Use 128 characters or fewer.')

export const signupSchema = z.object({
  name: z.string().trim().min(1, 'Enter your full name.').max(120, 'Use 120 characters or fewer.'),
  password: newPasswordSchema,
})

export const completeResetSchema = z.object({
  password: newPasswordSchema,
  confirmPassword: z.string().min(1, 'Confirm your new password.'),
}).refine(({ password, confirmPassword }) => password === confirmPassword, {
  path: ['confirmPassword'],
  error: 'The passwords do not match.',
})

export const sessionResponseSchema = z.object({
  next: z.enum(['workspace', 'institution-selection']),
})

const membershipSchema = z.object({ id: z.number(), name: z.string(), role: z.string(), roleName: z.string() })

export const activeSessionSchema = z.object({
  user: z.object({ id: z.number(), name: z.string(), email: z.string() }),
  memberships: z.array(membershipSchema),
  activeInstitution: membershipSchema.nullable(),
  presentation: z.object({ accent: z.string().regex(/^#[a-f0-9]{6}$/i), hasLogo: z.boolean(), version: z.number(), timezone: z.string(),
    dateFormat: z.enum(['iso', 'day-first', 'month-first']), timeFormat: z.enum(['12h', '24h']), defaultRole: z.string() }).nullable(),
  permissions: z.array(z.string()),
})

export const accessRequestSchema = emailSchema.extend({
  name: signupSchema.shape.name,
  institution: z.string().trim().min(1, 'Enter your institution name.').max(160, 'Use 160 characters or fewer.'),
})

export const invitationRoles = ['faculty', 'student', 'parent', 'staff', 'principal', 'hod'] as const

export const accessQueueSchema = z.array(z.object({
  id: z.number(),
  name: z.string(),
  email: z.string(),
  institution: z.string(),
  status: z.enum(['pending', 'sending', 'failed']),
  previous_role: z.enum(invitationRoles).nullable(),
}))
