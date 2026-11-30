import { zodResolver } from '@hookform/resolvers/zod'
import { useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { LuArrowRight, LuMail, LuUserRound } from 'react-icons/lu'
import { Link } from 'react-router'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Spinner } from '../../../components/ui/spinner'
import { authService, getAuthErrorMessage } from '../api/auth.api'
import { signupSchema } from '../auth.schema'
import type { SignupDetails } from '../auth.types'
import { PasswordInput } from '../components/password-input'

export function SignupPage() {
  const pending = useRef(false)
  const [accepted, setAccepted] = useState(false)
  const [error, setError] = useState('')
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<SignupDetails>({
    resolver: zodResolver(signupSchema),
    defaultValues: { name: '', email: '', password: '' },
  })
  const usingMock = import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE === 'mock'

  async function submit(details: SignupDetails) {
    if (pending.current) return
    pending.current = true
    setError('')
    try {
      await authService.signUp(details)
      reset()
      setAccepted(true)
    } catch (cause) {
      setError(getAuthErrorMessage(cause))
    } finally {
      pending.current = false
    }
  }

  return (
    <section className="auth-card" aria-labelledby="signup-heading">
      <header className="auth-intro">
        <h1 id="signup-heading">Create your account</h1>
        <p>Register with your institutional email to get started with Campus360.</p>
      </header>
      {accepted ? (
        <p className="form-notice" role="status">
          {usingMock
            ? 'Registration preview complete. No account was created and no email was sent.'
            : 'Check your inbox. If registration is available for this email, you’ll receive a verification link.'}
        </p>
      ) : (
        <form className="auth-form" noValidate onSubmit={handleSubmit(submit)}>
          <div className="field">
            <label htmlFor="signup-name">Full name</label>
            <div className="input-wrap">
              <LuUserRound className="input-icon" aria-hidden="true" />
              <Input
                {...register('name')}
                id="signup-name"
                autoComplete="name"
                placeholder="Enter your full name"
                required
                aria-invalid={!!errors.name}
                aria-describedby={errors.name ? 'signup-name-error' : undefined}
              />
            </div>
            {errors.name && <p id="signup-name-error" className="field-error" role="alert">{errors.name.message}</p>}
          </div>
          <div className="field">
            <label htmlFor="signup-email">Email address</label>
            <div className="input-wrap">
              <LuMail className="input-icon" aria-hidden="true" />
              <Input
                {...register('email')}
                id="signup-email"
                type="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="Enter your institutional email"
                required
                aria-invalid={!!errors.email}
                aria-describedby={errors.email ? 'signup-email-error' : undefined}
              />
            </div>
            {errors.email && <p id="signup-email-error" className="field-error" role="alert">{errors.email.message}</p>}
          </div>
          <div className="field">
            <label htmlFor="signup-password">Password</label>
            <PasswordInput
              {...register('password')}
              id="signup-password"
              autoComplete="new-password"
              placeholder="Create a password"
              required
              aria-invalid={!!errors.password}
              aria-describedby={errors.password ? 'signup-password-error' : 'signup-password-hint'}
            />
            {errors.password
              ? <p id="signup-password-error" className="field-error" role="alert">{errors.password.message}</p>
              : <p id="signup-password-hint" className="field-hint">Use 15 to 128 characters.</p>}
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? <><Spinner /> Creating account…</> : <>Create account <LuArrowRight aria-hidden="true" /></>}
          </Button>
        </form>
      )}
      <p className="account-switch">
        Already have an account? <Link className="text-link" to="/login">Sign in</Link>
      </p>
    </section>
  )
}
