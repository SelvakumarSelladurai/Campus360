import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  LuArrowDownUp, LuArrowRight, LuBuilding2, LuCheck, LuCircleAlert, LuClipboardList,
  LuLayoutDashboard, LuLogOut, LuRefreshCw, LuUsersRound,
} from 'react-icons/lu'
import { Link, Navigate, useParams } from 'react-router'
import { getDashboard, type DashboardOverview } from './dashboard.api'
import { RequestActivity } from './request-activity'
import { MemberDistribution } from './member-distribution'
import { requestStatuses } from './analytics'
import { AccessQueuePage } from '../auth/pages/access-queue-page'
import { can, canOpenWorkspace, workspacePermissions, type WorkspaceView } from '../auth/permissions'
import { AuditPage, RolesPage } from './roles-page'
import { MemberDetails } from './member-details'
import { CampusSettingsPage } from './campus-settings-page'
import { logoUrl } from './campus-settings.schema'
import { InstitutionPresentation, useInstitutionDates, type Presentation } from './institution-presentation'
import { InvitationsPage } from './invitations-page'
import { MemberDirectory } from './member-directory'
import './dashboard.css'

const DepartmentDirectory = lazy(() => import('../departments/department-directory').then(({ DepartmentDirectory }) => ({ default: DepartmentDirectory })))
const DepartmentDetails = lazy(() => import('../departments/department-details').then(({ DepartmentDetails }) => ({ default: DepartmentDetails })))
const ResourcePage = lazy(() => import('../resources/resource-page'))
const FacultyPage = lazy(() => import('../faculty/faculty-page'))
const StudentPage = lazy(() => import('../students/student-page'))
const AcademicPage = lazy(() => import('../academic/academic-page'))
const academicLoading = <div className="dashboard-panel dashboard-skeleton" role="status"><span className="sr-only">Loading academic management…</span></div>
const departmentLoading = <div className="dashboard-panel dashboard-skeleton" role="status"><span className="sr-only">Loading departments…</span></div>

type DashboardState =
  | { status: 'loading' | 'error' | 'sign-in' | 'denied' }
  | { status: 'ready'; overview: DashboardOverview; updatedAt: Date; refreshFailed?: boolean }

const statuses: Record<DashboardOverview['recentRequests'][number]['status'], string> = {
  pending: 'Pending',
  sending: 'Sending',
  failed: 'Delivery failed',
  approved: 'Approved',
  declined: 'Declined',
}

const numbers = new Intl.NumberFormat()
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

function requestDate(timestamp: number, format: (value: number) => string) {
  const days = Math.floor((Date.now() / 1000 - timestamp) / 86400)
  return days >= 0 && days <= 7 ? relative.format(-days, 'day') : format(timestamp * 1000)
}

export function AdminDashboard(props: DashboardProps) {
  return <InstitutionPresentation.Provider value={props.presentation}><DashboardLayout {...props} /></InstitutionPresentation.Provider>
}
type DashboardProps = {
  view: WorkspaceView
  permissions: readonly string[]
  presentation: Presentation | null
  onSettingsChanged: () => void
  institution: { id: number; name: string }
  user: { id: number; name: string; email: string }
  canSwitch: boolean
  signingOut: boolean
  signOutError: string
  onSignOut: () => void
}

function DashboardLayout({ view, permissions, institution, user, canSwitch, signingOut, signOutError, onSignOut, presentation, onSettingsChanged }: DashboardProps) {
  const formats = useInstitutionDates()
  const [state, setState] = useState<DashboardState>({ status: 'loading' })
  const [revision, setRevision] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const { memberId, departmentId } = useParams()
  const [period, setPeriod] = useState<7 | 30>(7)
  const [collapsed, setCollapsed] = useState(false)
  const drawer = useRef<HTMLDialogElement>(null)

  const allowed = canOpenWorkspace(permissions, view)
  const canReview = can(permissions, workspacePermissions.requests)

  useEffect(() => {
    if (view !== 'overview' || !allowed) return
    const request = new AbortController()
    getDashboard(institution.id, request.signal).then(
      (result) => {
        if (!request.signal.aborted) {
          setState(result.status === 'ready' ? { ...result, updatedAt: new Date() } : result)
          setRefreshing(false)
        }
      },
      () => {
        if (!request.signal.aborted) {
          setState((previous) => previous.status === 'ready'
            ? { ...previous, refreshFailed: true }
            : { status: 'error' })
          setRefreshing(false)
        }
      },
    )
    return () => request.abort()
  }, [institution.id, revision, view, allowed])

  function reload() {
    if (state.status !== 'ready') setState({ status: 'loading' })
    setRefreshing(true)
    setRevision((value) => value + 1)
  }

  if (state.status === 'sign-in') return <Navigate to="/login" replace />
  const overview = state.status === 'ready' ? state.overview : null
  const isOverview = view === 'overview'
  const title = { overview: 'Overview', academic: 'Academic Management', resources: 'Classrooms and Resources', faculty: 'Faculty', 'faculty-detail': 'Faculty profile', 'faculty-onboard': 'Faculty onboarding', 'faculty-offerings': 'Teaching offerings', 'faculty-portal': 'Faculty Portal', students: 'Students', 'student-detail': 'Student profile', 'student-admit': 'Student admission', 'student-portal': 'Student Portal', settings: 'Campus Settings', departments: 'Departments', 'department-detail': 'Department details', members: 'Members', 'member-detail': 'Member details', invitations: 'Invitations', roles: 'Roles & Permissions', audit: 'Audit logs', requests: 'Access requests' }[view]
  const links = [
    can(permissions, workspacePermissions.overview) && { to: '/workspace', icon: LuLayoutDashboard, label: 'Overview', current: isOverview },
    can(permissions, workspacePermissions.members) && { to: '/workspace/members', icon: LuUsersRound, label: 'Members', current: view === 'members' || view === 'member-detail' },
    can(permissions, workspacePermissions.invitations) && { to: '/workspace/invitations', icon: LuArrowRight, label: 'Invitations', current: view === 'invitations' },
    canOpenWorkspace(permissions, 'departments') && { to: '/workspace/departments', icon: LuBuilding2, label: 'Departments', current: view === 'departments' || view === 'department-detail' },
    canOpenWorkspace(permissions, 'academic') && { to: '/workspace/academic', icon: LuClipboardList, label: 'Academic Management', current: view === 'academic' },
    canOpenWorkspace(permissions, 'resources') && { to: '/workspace/academic/resources', icon: LuBuilding2, label: 'Classrooms and Resources', current: view === 'resources' },
    canOpenWorkspace(permissions, 'faculty') && { to: '/workspace/academic/faculty', icon: LuUsersRound, label: 'Faculty', current: view.startsWith('faculty') && view !== 'faculty-portal' },
    canOpenWorkspace(permissions, 'faculty-portal') && { to: '/workspace/faculty-portal', icon: LuLayoutDashboard, label: 'Faculty Portal', current: view === 'faculty-portal' },
    canOpenWorkspace(permissions, 'students') && { to: '/workspace/academic/students', icon: LuUsersRound, label: 'Students', current: view === 'students' || view === 'student-detail' || view === 'student-admit' },
    canOpenWorkspace(permissions, 'student-portal') && { to: '/workspace/student-portal', icon: LuLayoutDashboard, label: 'Student Portal', current: view === 'student-portal' },
    can(permissions, workspacePermissions.settings) && { to: '/workspace/settings', icon: LuBuilding2, label: 'Campus Settings', current: view === 'settings' },
    canReview && { to: '/workspace/access-requests', icon: LuClipboardList, label: 'Access requests', current: view === 'requests' },
    can(permissions, workspacePermissions.roles) && { to: '/workspace/roles', icon: LuCheck, label: 'Roles & Permissions', current: view === 'roles' },
    can(permissions, workspacePermissions.audit) && { to: '/workspace/audit-logs', icon: LuClipboardList, label: 'Audit logs', current: view === 'audit' },
    canSwitch && { to: '/select-institution', icon: LuArrowDownUp, label: 'Switch institution', current: false },
  ]
  const navigation = (
    <nav aria-label="Workspace" className="dashboard-nav">
      {links.map((link) => {
        if (!link) return null
        const { to, icon: Icon, label, current } = link
        return (
        <Link key={to} to={to} title={label} aria-label={label} aria-current={current ? 'page' : undefined} onClick={() => drawer.current?.close()}>
          <Icon aria-hidden="true" /><span>{label}</span>
        </Link>
        )
      })}
    </nav>
  )

  function exportActivity() {
    if (!overview) return
    const rows = overview.requestActivity.slice(-period).map(({ date, statuses }) =>
      [new Date(date * 1000).toISOString().slice(0, 10), ...requestStatuses.map(status => statuses[status] ?? 0)].join(','))
    const url = URL.createObjectURL(new Blob([['date_utc', ...requestStatuses].join(','), '\n', rows.join('\n')], { type: 'text/csv' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'campus360-access-activity.csv'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div style={presentation ? { '--dashboard-accent': presentation.accent } as CSSProperties : undefined} className={collapsed ? 'dashboard dashboard-collapsed' : 'dashboard'}>
      <a className="dashboard-skip" href="#dashboard-content">Skip to content</a>
      <dialog ref={drawer} className="dashboard-drawer" aria-label="Workspace navigation">
        <form method="dialog"><button className="btn btn-sm">Close navigation</button></form>
        {navigation}
      </dialog>
      <aside className="dashboard-sidebar">
        <Link className="dashboard-brand" to="/workspace">
          <img src={presentation?.hasLogo ? logoUrl(institution.id, presentation.version) : `${import.meta.env.BASE_URL}campus360-favicon.png`} onError={(event) => { const fallback = `${import.meta.env.BASE_URL}campus360-favicon.png`; if (!event.currentTarget.src.endsWith(fallback)) event.currentTarget.src = fallback }} width="36" height="36" alt="" />
          <span>Campus360</span>
        </Link>
        <div className="dashboard-institution">
          <LuBuilding2 aria-hidden="true" />
          <span>{institution.name}</span>
        </div>
        {navigation}
        <div className="dashboard-profile">
          <strong>{user.name}</strong>
          <span>{user.email}</span>
          <button type="button" disabled={signingOut} data-workspace-exit onClick={onSignOut}>
            <LuLogOut aria-hidden="true" />{signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </aside>

      <main className="dashboard-main" id="dashboard-content" tabIndex={-1}>
        <header className="dashboard-top">
          <div className="dashboard-top-actions">
            <button className="btn btn-sm btn-ghost dashboard-collapse-toggle" type="button" aria-pressed={collapsed} onClick={() => setCollapsed(!collapsed)}>Sidebar</button>
            <button className="btn btn-sm btn-outline dashboard-drawer-toggle" type="button" onClick={() => drawer.current?.showModal()}>Menu</button>
            <nav aria-label="Breadcrumb"><Link className="text-link" to="/workspace">Administration</Link> / {title}</nav>
          </div>
          <div className="dashboard-top-actions">
            {isOverview && canReview && overview && <details className="dashboard-menu"><summary>Notifications</summary>
              <div>{overview.openRequestCount ? <Link className="text-link" to="/workspace/access-requests">{overview.openRequestCount} open access requests</Link> : 'No open access requests.'}</div>
            </details>}
            <details className="dashboard-menu"><summary>Account</summary>
              <div><strong>{user.name}</strong><span>{user.email}</span><button type="button" className="btn btn-sm" disabled={signingOut} data-workspace-exit onClick={onSignOut}>Sign out</button></div>
            </details>
          </div>
          {isOverview && allowed && <div className="dashboard-top-actions">
            {state.status === 'ready' && <time dateTime={state.updatedAt.toISOString()}>Updated {formats.time(state.updatedAt)}</time>}
            <button type="button" className="btn btn-sm btn-outline" disabled={state.status === 'loading' || refreshing} onClick={reload}>
              <LuRefreshCw aria-hidden="true" /> {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>}
        </header>
        <div className="dashboard-body">
          <header className="dashboard-intro">
            <div>
              <h1>{allowed ? isOverview ? `Welcome, ${user.name}` : title : 'Access denied'}</h1>
              <p>{isOverview && allowed ? `Manage membership and access activity for ${institution.name}.` : institution.name}</p>
            </div>
            {isOverview && canReview && overview && <Link className="btn btn-primary dashboard-primary" to="/workspace/access-requests">
              Review access requests <LuArrowRight aria-hidden="true" />
            </Link>}
          </header>

          {signOutError && <p className="form-error" role="alert">{signOutError}</p>}
          {!allowed ? <div className="dashboard-panel dashboard-message" role="alert">Your role does not grant access to this page.</div>
            : view === 'members' ? <MemberDirectory institutionId={institution.id} userId={user.id} canManage={can(permissions, 'members:update') && can(permissions, 'roles:manage')} />
            : view === 'member-detail' && memberId ? <MemberDetails key={memberId} id={memberId} institutionId={institution.id} permissions={permissions} userId={user.id} />
            : view === 'invitations' ? <InvitationsPage />
            : view === 'departments' ? <Suspense fallback={departmentLoading}><DepartmentDirectory institutionId={institution.id} permissions={permissions} /></Suspense>
            : view === 'department-detail' && departmentId ? <Suspense fallback={departmentLoading}><DepartmentDetails key={departmentId} id={departmentId} institutionId={institution.id} permissions={permissions} /></Suspense>
            : view === 'resources' ? <Suspense fallback={<div className="dashboard-panel dashboard-skeleton" role="status"><span className="sr-only">Loading resources…</span></div>}><ResourcePage institutionId={institution.id} permissions={permissions} /></Suspense>
            : view === 'faculty' || view === 'faculty-detail' || view === 'faculty-onboard' || view === 'faculty-offerings' || view === 'faculty-portal'
              ? <Suspense fallback={<div className="dashboard-panel dashboard-skeleton" role="status"><span className="sr-only">Loading faculty workspace…</span></div>}><FacultyPage institutionId={institution.id} permissions={permissions} view={view} /></Suspense>
            : view === 'students' || view === 'student-detail' || view === 'student-admit' || view === 'student-portal'
              ? <Suspense fallback={<div className="dashboard-panel dashboard-skeleton" role="status"><span className="sr-only">Loading student workspace…</span></div>}><StudentPage institutionId={institution.id} permissions={permissions} view={view} /></Suspense>
            : view === 'academic' ? <Suspense fallback={academicLoading}><AcademicPage institutionId={institution.id} permissions={permissions} /></Suspense>
            : view === 'settings' ? <CampusSettingsPage institutionId={institution.id} editable={can(permissions, 'settings:update')} canReadAudit={can(permissions, 'audit_logs:read')} onSaved={onSettingsChanged} />
            : view === 'roles' ? <RolesPage canEdit={can(permissions, 'permissions:manage')} />
            : view === 'audit' ? <AuditPage />
            : view === 'requests' ? <div className="dashboard-panel dashboard-message"><AccessQueuePage permissions={permissions} /></div> : <>
          {state.status === 'loading' && (
            <div className="dashboard-loading" role="status">
              <span className="sr-only">Loading institution overview…</span>
              <div className="dashboard-metrics" aria-hidden="true">
                {[1, 2, 3].map((key) => <div className="dashboard-panel dashboard-skeleton" key={key} />)}
              </div>
            </div>
          )}
          {state.status === 'error' && (
            <div className="dashboard-panel dashboard-message">
              <p role="alert">The dashboard couldn’t load. Refresh to try again.</p>
            </div>
          )}
          {state.status === 'denied' && (
            <div className="dashboard-panel dashboard-message">
              <p role="alert">Admin access for this institution is unavailable.</p>
              {canSwitch && <Link className="text-link" to="/select-institution">Choose an institution</Link>}
            </div>
          )}
          {state.status === 'ready' && state.refreshFailed && (
            <p className="dashboard-notice" role="alert"><LuCircleAlert aria-hidden="true" />
              Refresh failed. Showing the last available totals for this institution.
            </p>
          )}
          {overview && <>
            <div className="dashboard-report-controls">
              <label>Reporting period <select className="select select-sm" value={period} onChange={(event) => setPeriod(event.target.value === '30' ? 30 : 7)}>
                <option value="7">Last 7 completed days</option><option value="30">Last 30 completed days</option>
              </select></label>
              <button className="btn btn-sm btn-outline" type="button" onClick={exportActivity}>Export activity CSV</button>
              {can(permissions, workspacePermissions.members) && <Link className="btn btn-sm btn-outline" to="/workspace/members">View members</Link>}
            </div>
            {overview.activeDepartmentCount !== null && <Link className="dashboard-panel dashboard-message text-link" to="/workspace/departments">{overview.activeDepartmentCount} active departments <LuArrowRight aria-hidden="true" className="inline" /></Link>}
            <DashboardData overview={overview} period={period} canReview={canReview} />
            {can(permissions, 'audit_logs:read') && <AuditPage preview />}
          </>}
          </>}
        </div>
      </main>
    </div>
  )
}

function DashboardData({ overview, period, canReview }: { overview: DashboardOverview; period: 7 | 30; canReview: boolean }) {
  const formats = useInstitutionDates()
  const growth = overview.memberGrowth.slice(-period)
  const peak = Math.max(1, ...growth.map(({ count }) => count))
  const newMembers = growth.reduce((total, day) => total + day.count, 0)
  const metrics = [
    { label: 'Total members', count: overview.memberCount, icon: LuUsersRound },
    { label: 'Open access requests', count: overview.openRequestCount, icon: LuClipboardList },
    { label: 'Active members', count: overview.activeMemberCount, icon: LuCheck },
    { label: 'Recorded joins in period', count: newMembers, icon: LuUsersRound },
  ]

  return (
    <>
      <dl className="dashboard-metrics" aria-label="Institution totals">
        {metrics.map(({ label, count, icon: Icon }) => (
          <div className="dashboard-panel dashboard-metric" key={label}>
            <span className="dashboard-metric-icon"><Icon aria-hidden="true" /></span>
            <dt>{label}</dt>
            <dd>{numbers.format(count)}</dd>
          </div>
        ))}
      </dl>
      <section className="dashboard-panel">
        <header className="dashboard-panel-header"><h2>Member growth</h2><span>{overview.suspendedMemberCount} suspended</span></header>
        <div className="dashboard-activity-content">
          <p>{newMembers} recorded joins over {period} completed UTC days.</p>
          {overview.unknownJoinDates > 0 && <p className="text-sm">Joining dates are unknown for {overview.unknownJoinDates} current memberships.</p>}
          {newMembers > 0 && <>
            <div className="dashboard-chart" aria-hidden="true">
              {growth.map(({ date, count }) => <div key={date} title={`${new Date(date * 1000).toISOString().slice(0, 10)} · ${count}`}>
                <span style={{ height: `${count / peak * 100}%` }} />
              </div>)}
            </div>
            <details className="dashboard-chart-table"><summary>View joins by date</summary>
              <table><thead><tr><th scope="col">Date (UTC)</th><th scope="col">Joins</th></tr></thead><tbody>{growth.map(({ date, count }) => <tr key={date}>
                <th scope="row">{new Date(date * 1000).toISOString().slice(0, 10)}</th><td>{count}</td>
              </tr>)}</tbody></table>
            </details>
          </>}
        </div>
      </section>

      {canReview && overview.failedRequestCount > 0 && (
        <p className="dashboard-notice">
          <LuCircleAlert aria-hidden="true" />
          <span>{numbers.format(overview.failedRequestCount)} {overview.failedRequestCount === 1 ? 'invitation needs' : 'invitations need'} a delivery retry.</span>
          <Link className="text-link" to="/workspace/access-requests">Review failed deliveries</Link>
        </p>
      )}

      <div className="dashboard-detail-grid">
        <RequestActivity activity={overview.requestActivity} period={period} />
        <MemberDistribution roles={overview.roles} total={overview.memberCount} />
      </div>

      {canReview && <section className="dashboard-panel" aria-labelledby="dashboard-requests">
          <header className="dashboard-panel-header">
            <h2 id="dashboard-requests">Recent access requests</h2>
            <Link className="text-link dashboard-queue-link" to="/workspace/access-requests">
              Review queue <LuArrowRight aria-hidden="true" />
            </Link>
          </header>
          {overview.recentRequests.length ? (
            <ul className="dashboard-request-list">
              {overview.recentRequests.map((item) => (
                <li key={item.id}>
                  <div className="dashboard-member-identity"><span className="dashboard-member-avatar" aria-hidden="true">{item.name.trim().slice(0, 1).toUpperCase()}</span>
                    <div className="dashboard-request-person"><strong>{item.name}</strong><span>{item.email}</span></div>
                  </div>
                  <span className="dashboard-status" data-status={item.status}>{statuses[item.status]}</span>
                  <time dateTime={new Date(item.createdAt * 1000).toISOString()} title={formats.dateTime(item.createdAt * 1000)}>
                    {requestDate(item.createdAt, formats.date)}
                  </time>
                </li>
              ))}
            </ul>
          ) : <p className="dashboard-message">No access requests yet.</p>}
      </section>}
    </>
  )
}
