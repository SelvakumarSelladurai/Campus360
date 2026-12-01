import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { LuBuilding2, LuMail, LuUserRound } from 'react-icons/lu'
import { Link } from 'react-router'
import type { z } from 'zod'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Spinner } from '../../../components/ui/spinner'
import { accessRequests, getAuthErrorMessage } from '../api/auth.api'
import { accessRequestSchema } from '../auth.schema'

const fields = [
  { name: 'name', label: 'Full name', placeholder: 'Enter your full name', autoComplete: 'name', icon: LuUserRound },
  { name: 'email', label: 'Institutional email', placeholder: 'Enter your institutional email', autoComplete: 'email', icon: LuMail },
  { name: 'institution', label: 'Institution name', placeholder: 'Enter your institution name', autoComplete: 'organization', icon: LuBuilding2 },
] as const

type RequestDetails = z.infer<typeof accessRequestSchema>

export function RequestAccessPage() {
  const [received, setReceived] = useState(false)
  const [error, setError] = useState('')
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<RequestDetails>({
    resolver: zodResolver(accessRequestSchema),
  })

  async function submit(details: RequestDetails) {
    setError('')
    try {
      await accessRequests.submit(details)
      setReceived(true)
    } catch (cause) {
      setError(getAuthErrorMessage(cause))
    }
  }

  return (
    <section className="auth-card" aria-labelledby="request-access-heading">
      <header className="auth-intro">
        <h1 id="request-access-heading">Request access</h1>
        <p>Use your institutional email and your institution’s official name.</p>
      </header>
      {received ? (
        <p className="form-notice" role="status">
          Request received. If your institution can process it, an administrator will review it and email you an invitation if approved.
        </p>
      ) : (
        <form className="auth-form" noValidate onSubmit={handleSubmit(submit)}>
          {fields.map(({ name, label, placeholder, autoComplete, icon: Icon }) => (
            <div className="field" key={name}>
              <label htmlFor={`access-${name}`}>{label}</label>
              <div className="input-wrap">
                <Icon className="input-icon" aria-hidden="true" />
                <Input
                  {...register(name)}
                  id={`access-${name}`}
                  placeholder={placeholder}
                  autoComplete={autoComplete}
                  type={name === 'email' ? 'email' : 'text'}
                  required
                  aria-invalid={!!errors[name]}
                  aria-describedby={errors[name] ? `access-${name}-error` : undefined}
                />
              </div>
              {errors[name] && <p className="field-error" role="alert" id={`access-${name}-error`}>{errors[name].message}</p>}
            </div>
          ))}
          {error && <p className="form-error" role="alert">{error}</p>}
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? <><Spinner /> Sending request…</> : 'Submit request'}
          </Button>
        </form>
      )}
      <p className="account-switch">
        Already have an account? <Link className="text-link" to="/forgot-password">Reset your password</Link>
      </p>
      <p className="account-switch">
        Need help? <Link className="text-link" to="/support">Contact support</Link>
        {' · '}<Link className="text-link" to="/login">Back to sign in</Link>
      </p>
    </section>
  )
}
