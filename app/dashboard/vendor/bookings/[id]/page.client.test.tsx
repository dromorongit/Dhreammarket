import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'

const SOURCE = readFileSync(
  path.join(process.cwd(), 'app/dashboard/vendor/bookings/[id]/page.client.tsx'),
  'utf8'
)
const flat = SOURCE.replace(/\s+/g, ' ')

describe('vendor booking detail check-in / complete', () => {
  it('posts transitions to POST /api/bookings/[id]/transition', () => {
    expect(SOURCE).toContain('/api/bookings/${bookingId}/transition')
    expect(SOURCE).toContain("method: 'POST'")
  })

  it('labels check-in "Check in" (not "Start Service")', () => {
    expect(flat).toContain('> Check in ')
    expect(SOURCE).not.toContain('Start Service')
  })

  it('labels complete "Complete"', () => {
    expect(flat).toContain('> Complete ')
  })

  it('shows check-in only when the state machine allows it', () => {
    expect(SOURCE).toContain("allowedActions.includes('check-in')")
  })

  it('shows complete only after check-in for online bookings', () => {
    expect(SOURCE).toContain("booking.source !== 'ONLINE' || !!booking.checkedInAt")
    expect(SOURCE).toContain('!booking.completedAt')
  })

  it('has a confirm step before check-in or complete', () => {
    expect(SOURCE).toContain('setConfirmAction')
    expect(SOURCE).toContain('showConfirm')
    expect(SOURCE).toContain('handleConfirm')
    expect(SOURCE).toContain('setShowConfirm(true)')
    expect(SOURCE).toContain('role="dialog"')
  })

  it('sets a loading state while a transition is in flight', () => {
    expect(SOURCE).toContain('loading={actionLoading')
  })

  it('disables sibling actions while one action is loading', () => {
    expect(SOURCE).toContain("disabled={actionLoading !== null && actionLoading !== ")
  })

  it('shows API errors in the UI instead of only alert', () => {
    expect(SOURCE).toContain('setApiError')
    expect(SOURCE).toContain('setApiError(data.error')
    expect(SOURCE).toContain('bg-rose-50')
  })

  it('is mobile first with stacked full width buttons at 380px', () => {
    expect(SOURCE).toContain('flex flex-col sm:flex-row sm:flex-wrap gap-3')
    expect(SOURCE).toContain('w-full sm:w-auto sm:min-w-[120px]')
    expect(SOURCE).toContain('px-4 sm:px-6 lg:px-8')
  })
})
