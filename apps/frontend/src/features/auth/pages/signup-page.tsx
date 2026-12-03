import { zodResolver } from '@hookform/resolvers/zod'
import { useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { LuArrowRight, LuUserRound } from 'react-icons/lu'
import { Link, useLocation, useNavigate } from 'react-router'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Spinner } from '../../../components/ui/spinner'
import { authService, getAuthErrorMessage } from '../api/auth.api'
import { signupSchema } from '../auth.schema'
import type { SignupDetails } from '../auth.types'
import { PasswordInput } from '../components/password-input'

export function SignupPage() {
  const { hash } = useLocation()
  const navigate = useNavigate()
  const invite = new URLSearchParams(hash.slice(1)).get('invite')
  const token = invite && /^[A-Za-z0-9_-]{43}$/.test(invite) ? invite : null
  const pending = useRef(false)
  const [accepted, setAccepted] = useState(false)
  const [error, setError] = useState('')
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<SignupDetails>({
    resolver: zodResolver(signupSchema),
    defaultValues: { name: '', password: '' },
  })

  async function submit(details: SignupDetails) {
    if (pending.current || !token) return
    pending.current = true
    setError('')
    try {
      await authService.acceptInvitation(token, details)
      reset()
      setAccepted(true)
      await navigate('/signup', { replace: true })
    } catch (cause) {
      setError(getAuthErrorMessage(cause))
    } finally {
      pending.current = false
    }
  }

  return (
    <section className="auth-card" aria-labelledby="signup-heading">
      <header className="auth-intro">
        <h1 id="signup-heading">{token || accepted ? 'Create your account' : 'Request an invitation'}</h1>
        {token && !accepted && <p>Set your name and password to activate your Campus360 account.</p>}
      </header>
      {accepted ? (
        <p className="form-notice" role="status">
          Your account is ready. Sign in with the email address that received the invitation.
        </p>
      ) : !token ? (
        <div className="auth-form">
          <p className="form-notice">
            {invite ? 'This invitation link is invalid. ' : ''}
            Request access from your institution’s Campus360 administrator.
          </p>
          <Link className="btn btn-primary min-h-[50px]" to="/request-access">
            Request access <LuArrowRight aria-hidden="true" />
          </Link>
          <Link className="text-link justify-self-center" to="/support">Contact support</Link>
        </div>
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
            {isSubmitting ? <><Spinner /> Activating account…</> : <>Activate account <LuArrowRight aria-hidden="true" /></>}
          </Button>
        </form>
      )}
      <p className="account-switch">
        Already have an account? <Link className="text-link" to="/login">Sign in</Link>
        {' · '}<Link className="text-link" to="/forgot-password">Reset your password</Link>
      </p>
    </section>
  )
}
