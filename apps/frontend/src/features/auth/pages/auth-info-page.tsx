import { LuArrowLeft } from 'react-icons/lu'
import { Link } from 'react-router'

export function AuthInfoPage({ heading, description, resources = [] }: {
  heading: string
  description: string
  resources?: ({ href: string; label: string } | undefined)[]
}) {
  return (
    <section className="auth-card" aria-labelledby="info-heading">
      <header className="auth-intro">
        <h1 id="info-heading">{heading}</h1>
        <p>{description}</p>
      </header>
      {resources.map((resource) => resource && (
        <a key={resource.href} className="text-link resource-link" href={resource.href}>{resource.label}</a>
      ))}
      <Link className="back-link text-link" to="/login"><LuArrowLeft aria-hidden="true" />Back to sign in</Link>
    </section>
  )
}
