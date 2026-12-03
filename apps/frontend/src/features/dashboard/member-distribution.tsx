import { useState } from 'react'
import type { DashboardOverview } from './dashboard.api'

const palette = ['#514acb', '#16746e', '#9b4a17', '#a14377', '#354e9e', '#695486']
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 })

export function MemberDistribution({ roles, total }: { roles: DashboardOverview['roles']; total: number }) {
  const [selected, setSelected] = useState<string | null>(null)
  let offset = 0
  const segments = roles.map(({ role, count }, index) => {
    const start = offset
    offset += total ? count / total * 100 : 0
    const color = !selected || selected === role ? palette[index % palette.length] : '#e5e6ef'
    return `${color} ${start}% ${offset}%`
  })

  return (
    <section className="dashboard-panel" aria-labelledby="dashboard-roles">
      <header className="dashboard-panel-header"><h2 id="dashboard-roles">Member distribution</h2></header>
      {total ? (
        <>
          <div className="dashboard-donut" style={{ background: `conic-gradient(${segments.join(',')})` }} aria-hidden="true">
            <div><strong>{total.toLocaleString()}</strong><span>Total members</span></div>
          </div>
          <ul className="dashboard-role-list">
            {roles.map(({ role, count }, index) => (
              <li key={role}><button type="button" aria-pressed={selected === role} onClick={() => setSelected(selected === role ? null : role)}>
                <i style={{ backgroundColor: palette[index % palette.length] }} /><span className="capitalize">{role}</span>
                <strong>{count.toLocaleString()} · {percent.format(count / total)}</strong>
              </button></li>
            ))}
          </ul>
        </>
      ) : <p className="dashboard-message">No memberships yet.</p>}
    </section>
  )
}
