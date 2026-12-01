import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { LuArrowLeft, LuMail } from 'react-icons/lu'
import { Link } from 'react-router'
import { z } from 'zod'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Spinner } from '../../../components/ui/spinner'
import { authService, getAuthErrorMessage } from '../api/auth.api'
import { emailSchema } from '../auth.schema'
import { NewPasswordForm } from '../components/new-password-form'

const codeSchema = z.object({ code: z.string().trim().regex(/^[0-9]{8}$/, 'Enter the eight digits from your email.') })
const usingMock = import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE === 'mock'

export function PasswordResetPage() {
  const [email, setEmail] = useState('')
  const [token, setToken] = useState('')
  const [completed, setCompleted] = useState(false)
  const [expired, setExpired] = useState(false)
  const [resending, setResending] = useState(false)
  const [error, setError] = useState('')
  const emailForm = useForm<{ email: string }>({
    resolver: zodResolver(emailSchema), defaultValues: { email: '' },
  })
  const codeForm = useForm<{ code: string }>({
    resolver: zodResolver(codeSchema), defaultValues: { code: '' },
  })

  async function requestCode(address: string) {
    setError('')
    setResending(true)
    try {
      await authService.requestPasswordReset(address)
      codeForm.reset()
      setEmail(address)
      setExpired(false)
    } catch (cause) {
      setError(getAuthErrorMessage(cause))
    } finally {
      setResending(false)
    }
  }

  async function verifyCode({ code }: { code: string }) {
    setError('')
    try {
      const verified = await authService.verifyPasswordReset(email, code)
      codeForm.reset()
      setToken(verified)
    } catch (cause) {
      setError(getAuthErrorMessage(cause))
    }
  }

  function restart() {
    setEmail('')
    setToken('')
    setError('')
    setExpired(false)
    codeForm.reset()
  }

  return (
    <section className="auth-card" aria-labelledby="reset-heading">
      <header className="auth-intro">
        <h1 id="reset-heading">Reset your password</h1>
        {!completed && !expired && <p>{token
          ? 'Email verified. Choose and confirm your new password.'
          : email
            ? 'If an account exists for this email, we’ll send an eight-digit code. Enter it here within 10 minutes.'
            : 'Enter your institutional email to receive a verification code.'}</p>}
      </header>
      {completed ? (
        <p className="form-notice" role="status">Your password was updated. Sign in with your new password.</p>
      ) : expired ? (
        <div className="auth-form">
          <p className="form-notice" role="status">Your verification has expired. Start a new reset to continue.</p>
          <Button onClick={restart}>Start a new reset</Button>
        </div>
      ) : token ? (
        <NewPasswordForm
          token={token}
          onComplete={() => { setToken(''); setCompleted(true) }}
          onExpired={() => { setToken(''); setExpired(true) }}
        />
      ) : email ? (
        <form key="code" className="auth-form" onSubmit={codeForm.handleSubmit(verifyCode)} noValidate>
          {usingMock && <p className="form-notice" role="status">Mock mode is enabled. Use the real backend to receive a code.</p>}
          <div className="field">
            <label htmlFor="reset-code">Verification code</label>
            <Input
              {...codeForm.register('code')}
              className="reset-code-input"
              id="reset-code"
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={8}
              required
              aria-invalid={!!codeForm.formState.errors.code}
              aria-describedby={codeForm.formState.errors.code ? 'reset-code-error' : undefined}
            />
            {codeForm.formState.errors.code && <p className="field-error" id="reset-code-error" role="alert">{codeForm.formState.errors.code.message}</p>}
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <Button type="submit" disabled={resending || codeForm.formState.isSubmitting}>
            {codeForm.formState.isSubmitting ? <><Spinner /> Verifying…</> : 'Verify email'}
          </Button>
          <div className="flex flex-wrap gap-4 text-sm">
            <button type="button" className="text-link" disabled={resending || codeForm.formState.isSubmitting} onClick={() => void requestCode(email)}>
              {resending ? 'Requesting code…' : 'Request a new code'}
            </button>
            <button type="button" className="text-link" disabled={resending || codeForm.formState.isSubmitting} onClick={restart}>Change email</button>
          </div>
        </form>
      ) : (
        <form key="email" className="auth-form" onSubmit={emailForm.handleSubmit(({ email }) => requestCode(email))} noValidate>
          <div className="field">
            <label htmlFor="reset-email">Email address</label>
            <div className="input-wrap">
              <LuMail className="input-icon" aria-hidden="true" />
              <Input
                {...emailForm.register('email')}
                id="reset-email"
                type="email"
                autoComplete="email"
                placeholder="Enter your institutional email"
                required
                aria-invalid={!!emailForm.formState.errors.email}
                aria-describedby={emailForm.formState.errors.email ? 'reset-email-error' : undefined}
              />
            </div>
            {emailForm.formState.errors.email && <p className="field-error" id="reset-email-error" role="alert">{emailForm.formState.errors.email.message}</p>}
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <Button type="submit" disabled={resending || emailForm.formState.isSubmitting}>
            {resending ? <><Spinner /> Requesting code…</> : 'Send verification code'}
          </Button>
        </form>
      )}
      <Link className="back-link text-link" to="/login"><LuArrowLeft aria-hidden="true" />Back to sign in</Link>
    </section>
  )
}
