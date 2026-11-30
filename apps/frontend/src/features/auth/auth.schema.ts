import { z } from 'zod'

export const emailSchema = z.object({
  email: z.string().trim().min(1, 'Enter your institutional email.').pipe(
    z.email('Enter a valid email address.'),
  ),
})

export const loginSchema = emailSchema.extend({
  password: z.string().min(1, 'Enter your password.'),
})

export const signupSchema = emailSchema.extend({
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
