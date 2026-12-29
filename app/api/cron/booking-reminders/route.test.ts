import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  sendBookingReminderNotification: vi.fn(),
}))

vi.mock('@/lib/booking/notify', () => ({
  sendBookingReminderNotification: mocks.sendBookingReminderNotification,
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

import { getPrisma } from '@/lib/prisma'
import { POST } from '@/app/api/cron/booking-reminders/route'

const mockGetPrisma = vi.mocked(getPrisma)

function resetMocks() {
  vi.clearAllMocks()
}

function buildRequest(authHeader: string | null, url = 'http://localhost/api/cron/booking-reminders'): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('authorization', authHeader)
  }
  return new NextRequest(url, { headers })
}

describe('Booking Reminders Cron', () => {
  beforeEach(() => {
    resetMocks()
    process.env.CRON_SECRET = 'correct-secret'
    mocks.sendBookingReminderNotification.mockResolvedValue(undefined)
    mockGetPrisma.mockReturnValue({
      booking: {
        findMany: vi.fn(async () => []),
      },
    } as any)
    vi.useFakeTimers().setSystemTime(new Date('2026-12-21T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.CRON_SECRET
  })

  it('returns 500 when CRON_SECRET is not set', async () => {
    delete process.env.CRON_SECRET
    const response = await POST(buildRequest('Bearer any-token'))
    const body = await response.json()
    expect(response.status).toBe(500)
    expect(body.error).toBe('Server misconfigured')
    expect(mocks.sendBookingReminderNotification).not.toHaveBeenCalled()
  })

  it('returns 401 when Bearer token does not match', async () => {
    const response = await POST(buildRequest('Bearer wrong-token'))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
    expect(mocks.sendBookingReminderNotification).not.toHaveBeenCalled()
  })

  it('returns 401 when no authorization header is sent', async () => {
    const response = await POST(buildRequest(null))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
    expect(mocks.sendBookingReminderNotification).not.toHaveBeenCalled()
  })

  it('returns 200 and sends reminders when authorized', async () => {
    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
  })
})
