import { zodResolver } from '@hookform/resolvers/zod'
import { useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { LuArrowLeft, LuMail } from 'react-icons/lu'
import { Link } from 'react-router'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Spinner } from '../../../components/ui/spinner'
import { authService, getAuthErrorMessage } from '../api/auth.api'
import { emailSchema } from '../auth.schema'

export function PasswordResetPage() {
  const pending = useRef(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<{ email: string }>({
    resolver: zodResolver(emailSchema),
    defaultValues: { email: '' },
  })

  async function submit({ email }: { email: string }) {
    if (pending.current) return
    pending.current = true
    setError('')
    try {
      await authService.requestPasswordReset(email)
      setSent(true)
    } catch (cause) {
      setError(getAuthErrorMessage(cause))
    } finally {
      pending.current = false
    }
  }

  return (
    <section className="auth-card" aria-labelledby="reset-heading">
      <header className="auth-intro">
        <h1 id="reset-heading">Reset your password</h1>
        <p>Enter your institutional email to request a password reset link.</p>
      </header>
      {sent ? <p className="form-notice" role="status">If an account exists for this email, you’ll receive reset instructions shortly.</p> : (
        <form className="auth-form" onSubmit={handleSubmit(submit)} noValidate>
          <div className="field">
            <label htmlFor="reset-email">Email address</label>
            <div className="input-wrap">
              <LuMail className="input-icon" aria-hidden="true" />
              <Input
                {...register('email')}
                id="reset-email"
                type="email"
                autoComplete="email"
                placeholder="Enter your institutional email"
                required
                aria-invalid={!!errors.email}
                aria-describedby={errors.email ? 'reset-email-error' : undefined}
              />
            </div>
            {errors.email && <p className="field-error" id="reset-email-error" role="alert">{errors.email.message}</p>}
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? <><Spinner /> Sending…</> : 'Send reset link'}
          </Button>
        </form>
      )}
      <Link className="back-link text-link" to="/login"><LuArrowLeft aria-hidden="true" />Back to sign in</Link>
    </section>
  )
}
