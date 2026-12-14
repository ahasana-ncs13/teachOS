import { DEFAULT_STUDY_TIMEZONE } from './studyConstants.js'
import { httpError } from './errors.js'

export function dateInTimezone(date, timeZone = DEFAULT_STUDY_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export function validDateString(value, name = 'startDate') {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  ) {
    throw httpError(`${name} must be a valid YYYY-MM-DD date.`, 400, 'INVALID_PLAN_DATE')
  }
  return value
}

export function addDays(dateStr, days) {
  const result = new Date(`${dateStr}T12:00:00Z`)
  result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}

export function weekdayShortLabel(dateStr) {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${dateStr}T12:00:00Z`))
}
