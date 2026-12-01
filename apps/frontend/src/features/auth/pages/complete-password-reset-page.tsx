import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { NewPasswordForm } from '../components/new-password-form'

export function CompletePasswordResetPage() {
  const { hash } = useLocation()
  const navigate = useNavigate()
  const token = new URLSearchParams(hash.slice(1)).get('token')
  const [completed, setCompleted] = useState(false)
  const [unavailable, setUnavailable] = useState(false)

  function onComplete() {
    setCompleted(true)
    void navigate('/reset-password', { replace: true })
  }

  return (
    <section className="auth-card" aria-labelledby="new-password-heading">
      <header className="auth-intro">
        <h1 id="new-password-heading">Set a new password</h1>
      </header>
      {completed ? (
        <p className="form-notice" role="status">Your password was updated. Sign in with your new password.</p>
      ) : token && /^[A-Za-z0-9_-]{43}$/.test(token) && !unavailable ? (
        <NewPasswordForm token={token} onComplete={onComplete} onExpired={() => setUnavailable(true)} />
      ) : (
        <div className="auth-form">
          <p className="form-notice" role="status">This reset link is unavailable. Request a verification code to continue.</p>
          <Link to="/forgot-password" className="btn btn-primary min-h-[50px]">Request a code</Link>
        </div>
      )}
      <Link className="back-link text-link" to="/login">Back to sign in</Link>
    </section>
  )
}
