import { LuLifeBuoy } from 'react-icons/lu'
import { Link } from 'react-router'
import { LoginForm } from '../components/login-form'

export function LoginPage() {
  return (
    <section className="auth-card" aria-labelledby="sign-in-heading">
      <header className="auth-intro">
        <h1 id="sign-in-heading">Welcome back</h1>
        <p>Sign in to your Campus360 account to access your institution’s workspace.</p>
      </header>
      <LoginForm />
      <p className="account-switch">
        New to Campus360? <Link className="text-link" to="/signup">Activate your account</Link>
      </p>
      <p className="support-line">
        <LuLifeBuoy aria-hidden="true" />
        <span>Having trouble signing in? <Link className="text-link" to="/support">Contact support</Link>.</span>
      </p>
    </section>
  )
}
