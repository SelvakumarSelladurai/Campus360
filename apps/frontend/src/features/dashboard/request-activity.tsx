import { comparePeriods, requestStatuses } from './analytics'
import type { DashboardOverview } from './dashboard.api'

const format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' })
const labels = { pending: 'Pending', sending: 'Sending', failed: 'Delivery failed', approved: 'Approved', declined: 'Declined' }

export function RequestActivity({ activity, period }: {
  activity: DashboardOverview['requestActivity']; period: 7 | 30
}) {
  const { current, total, previous, change } = comparePeriods(activity, period)
  const peak = Math.max(1, ...current.map((day) => day.count))
  const dateLabel = (date: number) => format.format(date * 1000)

  return (
    <section className="dashboard-panel" aria-labelledby="dashboard-activity">
      <header className="dashboard-panel-header">
        <div><h2 id="dashboard-activity">Access request activity</h2><p>Submission date and current status · UTC</p></div>
      </header>
      <div className="dashboard-activity-content">
        <p className="dashboard-activity-total" role="status">
          <strong>{total.toLocaleString()}</strong> submissions over {period} completed days
          <span className="dashboard-comparison">
            Previous period {previous.toLocaleString()}{change !== null && ` · ${percent.format(change)}`}
          </span>
        </p>
        {total ? (
          <>
            <ul className="dashboard-legend">
              {requestStatuses.map((status) => <li key={status}><i data-series={status} />{labels[status]}</li>)}
            </ul>
            <div className="dashboard-chart" aria-hidden="true">
              {current.map(({ date, statuses, count }) => (
                <div key={date} title={`${dateLabel(date)} · ${requestStatuses.map(s => `${labels[s]} ${statuses[s] ?? 0}`).join(' · ')}`}>
                  <div className="dashboard-stack" style={{ height: `${count / peak * 100}%` }}>
                    {requestStatuses.map((status) => !!statuses[status] &&
                      <span key={status} data-series={status} style={{ height: `${statuses[status] / count * 100}%` }} />)}
                  </div>
                </div>
              ))}
            </div>
            <div className="dashboard-chart-dates" aria-hidden="true">
              <span>{dateLabel(current[0].date)}</span><span>{dateLabel(current[current.length - 1].date)}</span>
            </div>
            <details className="dashboard-chart-table">
              <summary>View daily breakdown</summary>
              <table>
                <caption className="sr-only">Daily submissions and their current status</caption>
                <thead><tr><th scope="col">Date</th><th scope="col">Requests by status</th></tr></thead>
                <tbody>{current.map(({ date, count, statuses }) => (
                  <tr key={date}><th scope="row">{dateLabel(date)}</th><td>{count
                    ? requestStatuses.filter(s => statuses[s]).map(s => `${labels[s]} ${statuses[s]}`).join(' · ')
                    : '0'}</td></tr>
                ))}</tbody>
              </table>
            </details>
          </>
        ) : <p className="dashboard-empty">No requests were submitted in this period.</p>}
      </div>
    </section>
  )
}
