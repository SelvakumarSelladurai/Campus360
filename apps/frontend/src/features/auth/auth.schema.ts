import { z } from 'zod'

export const emailSchema = z.object({
  email: z.string().trim().min(1, 'Enter your institutional email.').pipe(
    z.email('Enter a valid email address.'),
  ),
})

export const loginSchema = emailSchema.extend({
  password: z.string().min(1, 'Enter your password.'),
})

export const sessionResponseSchema = z.object({
  next: z.enum(['workspace', 'institution-selection']),
})
