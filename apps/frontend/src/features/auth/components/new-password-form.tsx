import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import type { z } from 'zod'
import { Button } from '../../../components/ui/button'
import { Spinner } from '../../../components/ui/spinner'
import { AuthError, authService, getAuthErrorMessage } from '../api/auth.api'
import { completeResetSchema } from '../auth.schema'
import { PasswordInput } from './password-input'

type ResetDetails = z.infer<typeof completeResetSchema>
const fields = [
  { name: 'password', label: 'New password' },
  { name: 'confirmPassword', label: 'Confirm new password' },
] as const

export function NewPasswordForm({ token, onComplete, onExpired }: {
  token: string
  onComplete: () => void
  onExpired: () => void
}) {
  const [error, setError] = useState('')
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<ResetDetails>({
    resolver: zodResolver(completeResetSchema),
    defaultValues: { password: '', confirmPassword: '' },
  })

  async function submit({ password }: ResetDetails) {
    setError('')
    try {
      await authService.completePasswordReset(token, password)
      onComplete()
    } catch (cause) {
      if (cause instanceof AuthError && cause.reason === 'reset-link') onExpired()
      else setError(getAuthErrorMessage(cause))
    }
  }

  return (
    <form className="auth-form" noValidate onSubmit={handleSubmit(submit)}>
      {fields.map(({ name, label }) => (
        <div className="field" key={name}>
          <label htmlFor={`reset-${name}`}>{label}</label>
          <PasswordInput
            {...register(name)}
            id={`reset-${name}`}
            autoComplete="new-password"
            required
            aria-invalid={!!errors[name]}
            aria-describedby={errors[name] ? `reset-${name}-error` : name === 'password' ? 'reset-password-hint' : undefined}
          />
          {errors[name] ? (
            <p id={`reset-${name}-error`} className="field-error" role="alert">{errors[name].message}</p>
          ) : name === 'password' && (
            <p id="reset-password-hint" className="field-hint">Use 15 to 128 characters.</p>
          )}
        </div>
      ))}
      {error && <p className="form-error" role="alert">{error}</p>}
      <Button type="submit" disabled={isSubmitting}>
        {isSubmitting ? <><Spinner /> Updating password…</> : 'Update password'}
      </Button>
    </form>
  )
}
