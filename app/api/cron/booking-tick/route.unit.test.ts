import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/cron/booking-tick/route'

// Mock the cron functions
vi.mock('@/lib/booking/cron', () => ({
  expireHolds: vi.fn(),
  vendorTimeout: vi.fn(),
  sendBookingReminders: vi.fn(),
  stuckNudge: vi.fn(),
}))

vi.mock('@/lib/booking/slot-generator', () => ({
  generateAllSlots: vi.fn(),
}))

vi.mock('@/lib/booking/reliability', () => ({
  recomputeAllStoreReliability: vi.fn(),
}))

import { expireHolds, vendorTimeout, sendBookingReminders, stuckNudge } from '@/lib/booking/cron'
import { generateAllSlots } from '@/lib/booking/slot-generator'
import { recomputeAllStoreReliability } from '@/lib/booking/reliability'

const SECRET = 'correct-secret'
const NOW = new Date('2026-12-31T12:00:00Z')

function buildRequest(authHeader: string | null, url = 'http://localhost/api/cron/booking-tick'): NextRequest {
  const headers = new Headers()
  if (authHeader) headers.set('authorization', authHeader)
  return new NextRequest(url, { headers })
}

describe('Booking Tick cron (unit tests)', () => {
  beforeEach(() => {
    process.env.CRON_SECRET = SECRET
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.CRON_SECRET
  })

  it('returns 500 when CRON_SECRET is not set', async () => {
    delete process.env.CRON_SECRET
    const res = await POST(buildRequest('Bearer any-token'))
    const body = await res.json()
    expect(res.status).toBe(500)
    expect(body.error).toBe('Server misconfigured')
  })

  it('returns 401 when the bearer token does not match CRON_SECRET', async () => {
    const res = await POST(buildRequest('Bearer wrong-token'))
    const body = await res.json()
    expect(res.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 401 when no authorization header is sent', async () => {
    const res = await POST(buildRequest(null))
    const body = await res.json()
    expect(res.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 200 when all steps succeed', async () => {
    expireHolds.mockResolvedValue({ expired: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    vendorTimeout.mockResolvedValue({ timedOut: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    sendBookingReminders.mockResolvedValue({ sent: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    stuckNudge.mockResolvedValue({ nudged: 1, skipped: 0, failed: 0, failedBookingIds: [] })

    const res = await POST(buildRequest('Bearer correct-secret'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.expireHolds).toEqual({ expired: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    expect(body.vendorTimeout).toEqual({ timedOut: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    expect(body.reminders).toEqual({ sent: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    expect(body.stuckNudge).toEqual({ nudged: 1, skipped: 0, failed: 0, failedBookingIds: [] })
  })

  it('returns 500 when a step throws an error', async () => {
    expireHolds.mockRejectedValue(new Error('DB connection failed'))
    vendorTimeout.mockResolvedValue({ timedOut: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    sendBookingReminders.mockResolvedValue({ sent: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    stuckNudge.mockResolvedValue({ nudged: 1, skipped: 0, failed: 0, failedBookingIds: [] })

    const res = await POST(buildRequest('Bearer correct-secret'))
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.ok).toBe(false)
    expect(body.expireHolds).toEqual({ error: 'DB connection failed' })
  })

  it('returns 500 when a step returns failed > 0', async () => {
    expireHolds.mockResolvedValue({ expired: 1, skipped: 0, failed: 2, failedBookingIds: ['b1', 'b2'] })
    vendorTimeout.mockResolvedValue({ timedOut: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    sendBookingReminders.mockResolvedValue({ sent: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    stuckNudge.mockResolvedValue({ nudged: 1, skipped: 0, failed: 0, failedBookingIds: [] })

    const res = await POST(buildRequest('Bearer correct-secret'))
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.ok).toBe(false)
    expect(body.expireHolds).toEqual({ expired: 1, skipped: 0, failed: 2, failedBookingIds: ['b1', 'b2'] })
  })

  it('returns 500 when daily scope step has failed > 0', async () => {
    expireHolds.mockResolvedValue({ expired: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    vendorTimeout.mockResolvedValue({ timedOut: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    sendBookingReminders.mockResolvedValue({ sent: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    stuckNudge.mockResolvedValue({ nudged: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    generateAllSlots.mockResolvedValue({ totalCreated: 5, totalSkipped: 0, results: [] })
    recomputeAllStoreReliability.mockResolvedValue({ count: 10 })

    const res = await POST(buildRequest('Bearer correct-secret', 'http://localhost/api/cron/booking-tick?scope=daily'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)

    // Now test with errors in generateSlots results
    vi.clearAllMocks()
    expireHolds.mockResolvedValue({ expired: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    vendorTimeout.mockResolvedValue({ timedOut: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    sendBookingReminders.mockResolvedValue({ sent: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    stuckNudge.mockResolvedValue({ nudged: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    generateAllSlots.mockResolvedValue({ totalCreated: 5, totalSkipped: 0, results: [{ serviceId: 's1', slotsCreated: 5, slotsSkipped: 0, errors: ['Some error'] }] })
    recomputeAllStoreReliability.mockResolvedValue({ count: 10 })

    const res2 = await POST(buildRequest('Bearer correct-secret', 'http://localhost/api/cron/booking-tick?scope=daily'))
    const body2 = await res2.json()

    expect(res2.status).toBe(500)
    expect(body2.ok).toBe(false)
  })

  it('all steps still run even when one fails', async () => {
    expireHolds.mockRejectedValue(new Error('DB connection failed'))
    vendorTimeout.mockResolvedValue({ timedOut: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    sendBookingReminders.mockResolvedValue({ sent: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    stuckNudge.mockResolvedValue({ nudged: 1, skipped: 0, failed: 0, failedBookingIds: [] })

    const res = await POST(buildRequest('Bearer correct-secret'))
    const body = await res.json()

    expect(res.status).toBe(500)
    // All steps should have been called
    expect(expireHolds).toHaveBeenCalled()
    expect(vendorTimeout).toHaveBeenCalled()
    expect(sendBookingReminders).toHaveBeenCalled()
    expect(stuckNudge).toHaveBeenCalled()
    // Results should contain all steps
    expect(body.expireHolds).toEqual({ error: 'DB connection failed' })
    expect(body.vendorTimeout).toEqual({ timedOut: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    expect(body.reminders).toEqual({ sent: 1, skipped: 0, failed: 0, failedBookingIds: [] })
    expect(body.stuckNudge).toEqual({ nudged: 1, skipped: 0, failed: 0, failedBookingIds: [] })
  })
})