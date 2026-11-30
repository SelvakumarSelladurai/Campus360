import { z } from 'zod'

export const emailSchema = z.object({
  email: z.string().trim().min(1, 'Enter your institutional email.').pipe(
    z.email('Enter a valid email address.'),
  ),
})

export const loginSchema = emailSchema.extend({
  password: z.string().min(1, 'Enter your password.'),
})

export const signupSchema = z.object({
  name: z.string().trim().min(1, 'Enter your full name.').max(120, 'Use 120 characters or fewer.'),
  password: z.string().min(15, 'Use at least 15 characters.').max(128, 'Use 128 characters or fewer.'),
})

export const sessionResponseSchema = z.object({
  next: z.enum(['workspace', 'institution-selection']),
})

export const activeSessionSchema = z.object({
  user: z.object({ id: z.number(), name: z.string(), email: z.string() }),
  memberships: z.array(z.object({ id: z.number(), name: z.string(), role: z.string() })),
})

export const accessRequestSchema = emailSchema.extend({
  email: emailSchema.shape.email.refine((email) => email.length <= 254, 'Use 254 characters or fewer.'),
  name: signupSchema.shape.name,
  institution: z.string().trim().min(1, 'Enter your institution name.').max(160, 'Use 160 characters or fewer.'),
})

export const invitationRoles = ['faculty', 'student', 'parent', 'staff', 'principal'] as const

export const accessQueueSchema = z.array(z.object({
  id: z.number(),
  name: z.string(),
  email: z.string(),
  institution: z.string(),
  status: z.enum(['pending', 'sending', 'failed']),
  previous_role: z.enum(invitationRoles).nullable(),
}))
