import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/paystack', () => ({
  verifyPaystackPayment: vi.fn(),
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
import { verifyPaystackPayment } from '@/lib/paystack'
import { GET } from '@/app/api/bookings/[id]/payment-status/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockVerifyPaystackPayment = vi.mocked(verifyPaystackPayment)

const booking = {
  id: 'booking-1',
  customerId: 'customer-1',
  vendorId: 'vendor-1',
  status: 'PENDING',
  payments: [{ id: 'payment-1', status: 'PENDING', paystackRef: 'ref-1', amount: { equals: () => true }, currency: 'GHS' }],
}

function requestWith(token = 'tok', url = 'http://localhost/api/bookings/booking-1/payment-status') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url,
    method: 'GET',
  } as any
}

// This route types params as Promise<{ id: string }>
const routeParams = { params: Promise.resolve({ id: 'booking-1' }) }

function prismaWith(bookingResult: any) {
  mockGetPrisma.mockReturnValue({
    booking: {
      findUnique: vi.fn(async () => bookingResult),
    },
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  prismaWith(booking)
})

describe('GET /api/bookings/[id]/payment-status', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await GET(requestWith(null), routeParams)
    expect(res.status).toBe(401)
  })

  it('403 when not a party to the booking (no Paystack verification)', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'stranger-2', role: 'CUSTOMER' })
    const res = await GET(requestWith('tok'), routeParams)
    expect(res.status).toBe(403)
    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
  })

  it('403 when a vendor who is not this booking vendor tries', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-2', role: 'VENDOR' })
    const res = await GET(requestWith('tok'), routeParams)
    expect(res.status).toBe(403)
    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
  })

  it('429 when rate limit exceeded for payment-status', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const res = await GET(requestWith('tok'), routeParams)
    expect(res.status).toBe(429)
  })
})
