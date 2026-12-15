export const SUPPORT_HOURS_TEXT = 'Monday to Friday, 9am to 6pm GMT'

// True only Monday to Friday from 09:00 inclusive to 18:00 exclusive, in UTC.
// No holiday handling.
export function isWithinSupportHours(now: Date): boolean {
  const day = now.getUTCDay()
  if (day < 1 || day > 5) return false
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes()
  return minutes >= 9 * 60 && minutes < 18 * 60
}
