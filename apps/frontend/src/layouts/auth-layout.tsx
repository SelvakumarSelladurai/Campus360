import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { BrandLogo } from '../components/common/brand-logo'

export default function AuthLayout({ children, brandPanel }: {
  children: ReactNode
  brandPanel: ReactNode
}) {
  return (
    <div className="auth-layout">
      <main className="auth-main">
        <header className="auth-header"><BrandLogo /></header>
        <div className="auth-center">{children}</div>
        <footer className="auth-footer">
          <span>© {new Date().getFullYear()} Campus360</span>
          <nav aria-label="Legal">
            <Link to="/privacy">Privacy policy</Link>
            <Link to="/terms">Terms</Link>
          </nav>
        </footer>
      </main>
      {brandPanel}
    </div>
  )
}
