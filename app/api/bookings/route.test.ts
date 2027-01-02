import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => (request: any) => ({ success: true })),
  resetRateLimitStore: vi.fn(() => {}),
}))

vi.mock('@/lib/booking', () => ({
  createBooking: vi.fn(),
  getBookings: vi.fn(),
}))

vi.mock('@/lib/booking/validation', () => ({
  createBookingSchema: { safeParse: vi.fn(() => ({ success: true, data: { slotId: 'slot-1', quantity: 1 } })) },
  getBookingsQuerySchema: { safeParse: vi.fn(() => ({ success: true, data: {} })) },
}))

import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit, resetRateLimitStore } from '@/lib/rate-limit'
import { createBooking, getBookings } from '@/lib/booking'

const mockGetPrisma = vi.mocked(getPrisma)
const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockCreateBooking = vi.mocked(createBooking)
const mockGetBookings = vi.mocked(getBookings)

function requestWith(body: unknown, token = 'tok', url = 'http://localhost/api/bookings') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url,
    json: async () => body,
    method: 'POST',
  } as any
}

function getRequestWith(token = 'tok', url = 'http://localhost/api/bookings') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url,
    method: 'GET',
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  mockCreateBooking.mockResolvedValue({ booking: { id: 'booking-1' }, payment: null })
  mockGetBookings.mockResolvedValue({ bookings: [], total: 0, totalPages: 0 })
})

describe('POST /api/bookings (create)', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const { POST } = await import('@/app/api/bookings/route')
    const res = await POST(requestWith({ slotId: 'slot-1', quantity: 1 }, null))
    expect(res.status).toBe(401)
  })

  it('403 when not a customer (create blocked, no write)', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
    const { POST } = await import('@/app/api/bookings/route')
    const res = await POST(requestWith({ slotId: 'slot-1', quantity: 1 }))
    expect(res.status).toBe(403)
    expect(mockCreateBooking).not.toHaveBeenCalled()
  })

  it('200 when customer creates a booking', async () => {
    const { POST } = await import('@/app/api/bookings/route')
    const res = await POST(requestWith({ slotId: 'slot-1', quantity: 1 }))
    expect(res.status).toBe(201)
    expect(mockCreateBooking).toHaveBeenCalled()
  })

  it('429 when rate limit exceeded for booking create', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const { POST } = await import('@/app/api/bookings/route')
    const res = await POST(requestWith({ slotId: 'slot-1', quantity: 1 }))
    expect(res.status).toBe(429)
  })
})

describe('GET /api/bookings (list)', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const { GET } = await import('@/app/api/bookings/route')
    const res = await GET(getRequestWith(null))
    expect(res.status).toBe(401)
  })
})
