import { Link } from 'react-router'
import wordmark from '../../assets/branding/campus360-logo.svg'

export function BrandLogo() {
  return (
    <Link className="brand-logo" to="/login">
      <img src={wordmark} width="177" height="40" alt="Campus360 home" />
    </Link>
  )
}
