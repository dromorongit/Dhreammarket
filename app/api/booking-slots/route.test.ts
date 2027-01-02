import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/booking', () => ({
  createBookingSlot: vi.fn(),
  getBookingSlots: vi.fn(),
  getBookingSlotById: vi.fn(),
  getAvailableSlots: vi.fn(),
}))

vi.mock('@/lib/booking/validation', () => ({
  createSlotSchema: { safeParse: vi.fn(() => ({ success: true, data: {} })) },
  getSlotsQuerySchema: { safeParse: vi.fn(() => ({ success: true, data: {} })) },
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => (request: any) => ({ success: true })),
  resetRateLimitStore: vi.fn(() => {}),
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit, resetRateLimitStore } from '@/lib/rate-limit'
import { createBookingSlot } from '@/lib/booking'
import { GET, POST } from '@/app/api/booking-slots/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockCreateBookingSlot = vi.mocked(createBookingSlot)

function requestWith(body: unknown, token = 'tok', url = 'http://localhost/api/booking-slots') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url,
    json: async () => body,
    method: 'POST',
  } as any
}

function getRequestWith(url = 'http://localhost/api/booking-slots') {
  return {
    cookies: { get: vi.fn(() => ({ value: 'tok' })) },
    url,
    method: 'GET',
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
  mockCreateBookingSlot.mockResolvedValue({ slot: { id: 'slot-1' }, error: null })
  mockGetPrisma.mockReturnValue({
    bookingSlot: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
    },
  } as any)
})

describe('POST /api/booking-slots', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await POST(requestWith({ serviceId: 'service-1', startAt: '2027-01-01T10:00:00Z', endAt: '2027-01-01T11:00:00Z', capacity: 1, price: 1000, currency: 'GHS' }, null))
    expect(res.status).toBe(401)
  })

  it('403 when not a vendor (create blocked, no slot write)', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
    const res = await POST(requestWith({ serviceId: 'service-1', startAt: '2027-01-01T10:00:00Z', endAt: '2027-01-01T11:00:00Z', capacity: 1, price: 1000, currency: 'GHS' }))
    expect(res.status).toBe(403)
    expect(mockCreateBookingSlot).not.toHaveBeenCalled()
  })

  it('429 when rate limit exceeded for booking-slots POST', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const res = await POST(requestWith({ serviceId: 'service-1', startAt: '2027-01-01T10:00:00Z', endAt: '2027-01-01T11:00:00Z', capacity: 1, price: 1000, currency: 'GHS' }, 'tok'))
    expect(res.status).toBe(429)
  })
})

describe('GET /api/booking-slots', () => {
  it('200 returns slots publicly (no auth required)', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await GET(getRequestWith())
    expect(res.status).toBe(200)
  })

  it('429 when rate limit exceeded for booking-slots GET', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await GET(getRequestWith())
    expect(res.status).toBe(429)
  })
})
