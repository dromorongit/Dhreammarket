import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

vi.mock('@/lib/booking', () => ({
  getAvailableSlots: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => (request: any) => ({ success: true })),
  resetRateLimitStore: vi.fn(() => {}),
}))

import { getAvailableSlots } from '@/lib/booking'
import { rateLimit, resetRateLimitStore } from '@/lib/rate-limit'
import { GET } from '@/app/api/booking-slots/availability/route'

const mockGetAvailableSlots = vi.mocked(getAvailableSlots)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)

function requestWith(url = 'http://localhost/api/booking-slots/availability?serviceId=service-1') {
  return {
    url,
    method: 'GET',
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockGetAvailableSlots.mockResolvedValue([{ id: 'slot-1' }])
})

describe('GET /api/booking-slots/availability (public browse)', () => {
  it('200 returns available slots without auth', async () => {
    const res = await GET(requestWith())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.slots).toHaveLength(1)
  })

  it('400 when serviceId missing', async () => {
    const res = await GET(requestWith('http://localhost/api/booking-slots/availability'))
    expect(res.status).toBe(400)
  })

  it('429 when rate limit exceeded for availability', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const res = await GET(requestWith())
    expect(res.status).toBe(429)
  })
})
