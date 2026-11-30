import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { LuArrowRight, LuCircleAlert, LuMail } from 'react-icons/lu'
import { Link } from 'react-router'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { Spinner } from '../../../components/ui/spinner'
import { loginSchema } from '../auth.schema'
import type { LoginCredentials } from '../auth.types'
import { useLogin } from '../hooks/use-login'
import { PasswordInput } from './password-input'

export function LoginForm() {
  const { error, isPending, signIn } = useLogin()
  const { register, handleSubmit, formState: { errors } } = useForm<LoginCredentials>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  })

  return (
    <form className="auth-form" onSubmit={handleSubmit(signIn)} noValidate>
      <div className="field">
        <label htmlFor="login-email">Email address</label>
        <div className="input-wrap">
          <LuMail className="input-icon" aria-hidden="true" />
          <Input
            {...register('email')}
            id="login-email"
            type="email"
            placeholder="Enter your institutional email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            aria-invalid={!!errors.email}
            aria-describedby={errors.email ? 'login-email-error' : undefined}
          />
        </div>
        {errors.email && <p className="field-error" id="login-email-error" role="alert">{errors.email.message}</p>}
      </div>

      <div className="field">
        <div className="field-heading">
          <label htmlFor="login-password">Password</label>
          <Link className="text-link" to="/forgot-password">Forgot password?</Link>
        </div>
        <PasswordInput
          {...register('password')}
          id="login-password"
          placeholder="Enter your password"
          autoComplete="current-password"
          required
          aria-invalid={!!errors.password}
          aria-describedby={errors.password ? 'login-password-error' : undefined}
        />
        {errors.password && <p className="field-error" id="login-password-error" role="alert">{errors.password.message}</p>}
      </div>

      {error && <p className="form-error" role="alert"><LuCircleAlert aria-hidden="true" />{error}</p>}
      <Button type="submit" disabled={isPending}>
        {isPending ? <><Spinner /> Signing in…</> : <>Sign in <LuArrowRight aria-hidden="true" /></>}
      </Button>
      <span className="sr-only" role="status">{isPending ? 'Signing in' : ''}</span>
    </form>
  )
}
