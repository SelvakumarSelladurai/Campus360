import { LuArrowLeft } from 'react-icons/lu'
import { Link } from 'react-router'

export function AuthInfoPage({ heading, description, resource }: {
  heading: string
  description: string
  resource?: { href: string; label: string }
}) {
  return (
    <section className="auth-card" aria-labelledby="info-heading">
      <header className="auth-intro">
        <h1 id="info-heading">{heading}</h1>
        <p>{description}</p>
      </header>
      {resource && <a className="text-link resource-link" href={resource.href}>{resource.label}</a>}
      <Link className="back-link text-link" to="/login"><LuArrowLeft aria-hidden="true" />Back to sign in</Link>
    </section>
  )
}
