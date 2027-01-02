import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'

const SOURCE = readFileSync(path.join(process.cwd(), 'app/dashboard/vendor/bookings/BookingCard.tsx'), 'utf8')

describe('vendor booking card check-in / complete', () => {
  it('offers check-in for current or past confirmed bookings', () => {
    expect(SOURCE).toContain("actions.push('check-in')")
  })

  it('offers complete after check-in for online bookings', () => {
    expect(SOURCE).toContain("!booking.completedAt")
    expect(SOURCE).toContain("booking.source !== 'ONLINE' || !!booking.checkedInAt")
    expect(SOURCE).toContain("actions.push('complete')")
  })

  it('labels complete "Complete"', () => {
    expect(SOURCE).toContain("complete: 'Complete'")
  })

  it('posts to the booking transition api with a loading state', () => {
    expect(SOURCE).toContain('/api/bookings/${booking.id}/transition')
    expect(SOURCE).toContain("method: 'POST'")
    expect(SOURCE).toContain('loading={actionLoading')
  })
})
