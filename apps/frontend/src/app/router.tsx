import { useLayoutEffect } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router'
import { AuthBrandPanel, AuthInfoPage, LoginPage, PasswordResetPage, SignupPage } from '../features/auth'
import AuthLayout from '../layouts/auth-layout'

function AuthShell() {
  const { pathname } = useLocation()

  useLayoutEffect(() => {
    document.title = pathname === '/signup' ? 'Create an account · Campus360' : 'Sign in · Campus360'
    const heading = document.querySelector('main h1')
    if (heading instanceof HTMLElement && pathname !== '/login') {
      heading.tabIndex = -1
      heading.focus()
    }
  }, [pathname])

  return <AuthLayout brandPanel={<AuthBrandPanel />}><Outlet /></AuthLayout>
}

function getResource(value: string | undefined, label: string) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (url.protocol === 'https:') return { href: url.href, label }
  } catch {
    return undefined
  }
}

export default function Router() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AuthShell />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/register" element={<Navigate to="/signup" replace />} />
          <Route path="/forgot-password" element={<PasswordResetPage />} />
          <Route path="/support" element={<AuthInfoPage
            heading="Contact support"
            description="For help signing in, contact your institution’s IT help desk or Campus360 administrator."
            resource={getResource(import.meta.env.VITE_SUPPORT_URL, 'Open support portal')}
          />} />
          <Route path="/privacy" element={<AuthInfoPage
            heading="Privacy policy"
            description="Contact your institution for the privacy policy governing its Campus360 workspace."
            resource={getResource(import.meta.env.VITE_PRIVACY_URL, 'Read the privacy policy')}
          />} />
          <Route path="/terms" element={<AuthInfoPage
            heading="Terms of use"
            description="Contact your institution for the terms that apply to its Campus360 workspace."
            resource={getResource(import.meta.env.VITE_TERMS_URL, 'Read the terms of use')}
          />} />
          <Route path="/select-institution" element={<AuthInfoPage
            heading="Select an institution"
            description="Institution selection will be available when your workspaces are connected."
          />} />
          <Route path="/workspace" element={<AuthInfoPage
            heading="Institution workspace"
            description="The institution workspace is pending integration."
          />} />
        </Route>
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
