import { createContext, useContext, useMemo } from 'react'

export type Presentation = {
  accent: string; hasLogo: boolean; version: number; timezone: string
  dateFormat: 'iso' | 'day-first' | 'month-first'; timeFormat: '12h' | '24h'; defaultRole: string
}

export const InstitutionPresentation = createContext<Presentation | null>(null)

export function useInstitutionDates() {
  const region = useContext(InstitutionPresentation)
  return useMemo(() => {
    const timeZone = region?.timezone ?? 'UTC'
    const date = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    const time = new Intl.DateTimeFormat(undefined, { timeZone, hour: 'numeric', minute: '2-digit', hour12: region?.timeFormat === '12h' })
    function formatDate(value: Date | number) {
      const parts = Object.fromEntries(date.formatToParts(value).map(({ type, value }) => [type, value]))
      if (region?.dateFormat === 'day-first') return `${parts.day}/${parts.month}/${parts.year}`
      if (region?.dateFormat === 'month-first') return `${parts.month}/${parts.day}/${parts.year}`
      return `${parts.year}-${parts.month}-${parts.day}`
    }
    return {
      date: formatDate,
      time: (value: Date | number) => time.format(value),
      dateTime: (value: Date | number) => `${formatDate(value)} · ${time.format(value)}`,
    }
  }, [region])
}
