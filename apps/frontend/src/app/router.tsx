import { useLayoutEffect } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useMatch } from 'react-router'
import {
  AuthBrandPanel, AuthInfoPage, CompletePasswordResetPage, LoginPage, PasswordResetPage,
  RequestAccessPage, SessionPage, SignupPage,
} from '../features/auth'
import AuthLayout from '../layouts/auth-layout'

function AuthShell() {
  const { pathname } = useLocation()
  const workspace = useMatch('/workspace/*')

  useLayoutEffect(() => {
    const titles: Record<string, string> = {
      '/signup': 'Activate account',
      '/request-access': 'Request access',
      '/workspace/access-requests': 'Access requests',
      '/select-institution': 'Choose an institution',
      '/workspace': 'Institution workspace',
      '/workspace/members': 'Members',
      '/workspace/departments': 'Departments',
      '/workspace/settings': 'Campus Settings',
      '/workspace/invitations': 'Invitations',
      '/workspace/roles': 'Roles & Permissions',
      '/workspace/audit-logs': 'Audit logs',
      '/forgot-password': 'Forgot password',
      '/reset-password': 'Reset password',
    }
    document.title = `${titles[pathname] ?? (pathname.startsWith('/workspace/academic/resources') ? 'Resource Management' : pathname.startsWith('/workspace/academic/faculty') ? 'Faculty Management' : pathname === '/workspace/faculty-portal' ? 'Faculty Portal' : pathname.startsWith('/workspace/academic/students') ? 'Students' : pathname === '/workspace/student-portal' ? 'Student portal' : pathname.startsWith('/workspace/academic') ? 'Academic Management' : 'Sign in')} · Campus360`
    const heading = document.querySelector('main h1')
    if (heading instanceof HTMLElement && pathname !== '/login') {
      heading.tabIndex = -1
      heading.focus()
    }
  }, [pathname])

  return workspace ? <Outlet /> : <AuthLayout brandPanel={<AuthBrandPanel />}><Outlet /></AuthLayout>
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

function getSupportContacts() {
  const email = import.meta.env.VITE_SUPPORT_EMAIL?.trim()
  const phone = import.meta.env.VITE_SUPPORT_PHONE?.trim()
  const number = phone?.replace(/[.() -]/g, '')

  return [
    email && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)
      ? {
          href: `mailto:${encodeURIComponent(email).replace('%40', '@')}?subject=${encodeURIComponent('Campus360 invitation request')}`,
          label: `Email ${email}`,
        }
      : undefined,
    number && /^\+[1-9]\d{6,14}$/.test(number)
      ? { href: `tel:${number}`, label: `Call ${phone}` }
      : undefined,
    getResource(import.meta.env.VITE_SUPPORT_URL, 'Open support portal'),
  ]
}

export default function Router() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AuthShell />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/request-access" element={<RequestAccessPage />} />
          <Route path="/register" element={<Navigate to="/signup" replace />} />
          <Route path="/forgot-password" element={<PasswordResetPage />} />
          <Route path="/reset-password" element={<CompletePasswordResetPage />} />
          <Route path="/support" element={<AuthInfoPage
            heading="Contact support"
            description="For help signing in or requesting an invitation, contact your institution’s IT help desk or Campus360 administrator."
            resources={[{ href: '/forgot-password', label: 'Reset your password' }, ...getSupportContacts()]}
          />} />
          <Route path="/privacy" element={<AuthInfoPage
            heading="Privacy policy"
            description="Contact your institution for the privacy policy governing its Campus360 workspace."
            resources={[getResource(import.meta.env.VITE_PRIVACY_URL, 'Read the privacy policy')]}
          />} />
          <Route path="/terms" element={<AuthInfoPage
            heading="Terms of use"
            description="Contact your institution for the terms that apply to its Campus360 workspace."
            resources={[getResource(import.meta.env.VITE_TERMS_URL, 'Read the terms of use')]}
          />} />
          <Route path="/select-institution" element={<SessionPage institutionSelection />} />
          <Route path="/workspace" element={<SessionPage />} />
          <Route path="/workspace/members" element={<SessionPage view="members" />} />
          <Route path="/workspace/members/:memberId" element={<SessionPage view="member-detail" />} />
          <Route path="/workspace/departments" element={<SessionPage view="departments" />} />
          <Route path="/workspace/departments/:departmentId" element={<SessionPage view="department-detail" />} />
          <Route path="/workspace/academic/resources" element={<SessionPage view="resources" />} />
          <Route path="/workspace/academic/resources/:section" element={<SessionPage view="resources" />} />
          <Route path="/workspace/academic/resources/rooms/:roomId" element={<SessionPage view="resources" />} />
          <Route path="/workspace/academic/faculty" element={<SessionPage view="faculty" />} />
          <Route path="/workspace/academic/faculty/onboard" element={<SessionPage view="faculty-onboard" />} />
          <Route path="/workspace/academic/faculty/offerings" element={<SessionPage view="faculty-offerings" />} />
          <Route path="/workspace/academic/faculty/:facultyId" element={<SessionPage view="faculty-detail" />} />
          <Route path="/workspace/faculty-portal" element={<SessionPage view="faculty-portal" />} />
          <Route path="/workspace/academic/students" element={<SessionPage view="students" />} />
          <Route path="/workspace/academic/students/admit" element={<SessionPage view="student-admit" />} />
          <Route path="/workspace/academic/students/:studentId" element={<SessionPage view="student-detail" />} />
          <Route path="/workspace/student-portal" element={<SessionPage view="student-portal" />} />
          <Route path="/workspace/academic" element={<SessionPage view="academic" />} />
          <Route path="/workspace/academic/:section" element={<SessionPage view="academic" />} />
          <Route path="/workspace/academic/record/:kind/:academicId" element={<SessionPage view="academic" />} />
          <Route path="/workspace/settings" element={<SessionPage view="settings" />} />
          <Route path="/workspace/invitations" element={<SessionPage view="invitations" />} />
          <Route path="/workspace/roles" element={<SessionPage view="roles" />} />
          <Route path="/workspace/audit-logs" element={<SessionPage view="audit" />} />
          <Route path="/workspace/access-requests" element={<SessionPage view="requests" />} />
        </Route>
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
