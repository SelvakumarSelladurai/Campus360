export const requestStatuses = ['pending', 'sending', 'failed', 'approved', 'declined'] as const

export function comparePeriods(activity: { date: number; statuses: Record<string, number> }[], period: 7 | 30) {
  const days = activity.map((day) => ({
    ...day,
    count: Object.values(day.statuses).reduce((total, count) => total + count, 0),
  }))
  const current = days.slice(-period)
  const total = current.reduce((sum, day) => sum + day.count, 0)
  const previous = days.slice(-2 * period, -period).reduce((sum, day) => sum + day.count, 0)
  return { current, total, previous, change: previous ? (total - previous) / previous : null }
}
