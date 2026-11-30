import { Link } from 'react-router'
import wordmark from '../../assets/branding/Campus360_ Complete Campus Ecosystem.png'

export function BrandLogo() {
  return (
    <Link className="brand-logo" to="/login">
      <img src={wordmark} width="240" height="80" alt="Campus360 — The Complete Campus Ecosystem" />
    </Link>
  )
}
