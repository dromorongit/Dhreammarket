import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'

const mockBookingPaymentUpdate = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => ({
    booking: { findUnique: vi.fn() },
    bookingPayment: { update: mockBookingPaymentUpdate },
  })),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/paystack', () => ({
  initializePaystackPayment: vi.fn(),
  isPaystackConfigured: vi.fn(() => true),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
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
import { initializePaystackPayment } from '@/lib/paystack'
import { createNotification } from '@/lib/notifications'
import { POST } from '@/app/api/bookings/[id]/pay/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockInitializePaystackPayment = vi.mocked(initializePaystackPayment)
const mockCreateNotification = vi.mocked(createNotification)

const booking = {
  id: 'booking-1',
  customerId: 'customer-1',
  vendorId: 'vendor-1',
  status: 'PENDING',
  depositAmount: new Prisma.Decimal('1000'),
  currency: 'GHS',
  customer: { id: 'customer-1', email: 'c@test.com' },
  payments: [],
}

function requestWith(body: unknown, token = 'tok') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url: 'http://localhost/api/bookings/booking-1/pay',
    json: async () => body,
    method: 'POST',
  } as any
}

// This route types params as Promise<{ id: string }>
const routeParams = { params: Promise.resolve({ id: 'booking-1' }) }

function prismaWith(bookingResult: any) {
  mockGetPrisma.mockReturnValue({
    booking: {
      findUnique: vi.fn(async () => bookingResult),
    },
    bookingPayment: { update: mockBookingPaymentUpdate },
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  mockInitializePaystackPayment.mockResolvedValue({ data: { reference: 'ref-1', authorization_url: 'https://paystack.com' } })
  mockBookingPaymentUpdate.mockResolvedValue({})
  process.env.NEXT_PUBLIC_APP_URL = 'http://localhost'
  prismaWith(booking)
})

describe('POST /api/bookings/[id]/pay', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await POST(requestWith({}, null), routeParams)
    expect(res.status).toBe(401)
  })

  it('403 when not the customer or admin (pay blocked, no payment call)', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-2', role: 'VENDOR' })
    const res = await POST(requestWith({}, 'tok'), routeParams)
    expect(res.status).toBe(403)
    expect(mockInitializePaystackPayment).not.toHaveBeenCalled()
  })

  it('403 when a stranger tries to pay', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'stranger-2', role: 'CUSTOMER' })
    const res = await POST(requestWith({}, 'tok'), routeParams)
    expect(res.status).toBe(403)
    expect(mockInitializePaystackPayment).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('429 when rate limit exceeded for pay', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const res = await POST(requestWith({}, 'tok'), routeParams)
    expect(res.status).toBe(429)
    expect(mockInitializePaystackPayment).not.toHaveBeenCalled()
  })

  it('400 when any payment on the booking is PAID', async () => {
    prismaWith({
      ...booking,
      payments: [
        { id: 'payment-old', status: 'PENDING', authorizationUrl: 'https://paystack.com/old' },
        { id: 'payment-paid', status: 'PAID', authorizationUrl: 'https://paystack.com/paid' },
      ],
    })
    const res = await POST(requestWith({}, 'tok'), routeParams)
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toBe('Booking already paid')
    expect(mockInitializePaystackPayment).not.toHaveBeenCalled()
  })

  it('reuses a PENDING payment that already has a checkout URL', async () => {
    prismaWith({
      ...booking,
      payments: [
        {
          id: 'payment-pending',
          status: 'PENDING',
          reference: 'ref-pending',
          authorizationUrl: 'https://paystack.com/existing',
        },
      ],
    })
    const res = await POST(requestWith({}, 'tok'), routeParams)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.reference).toBe('ref-pending')
    expect(json.authorizationUrl).toBe('https://paystack.com/existing')
    expect(mockInitializePaystackPayment).not.toHaveBeenCalled()
  })

  it('starts a new checkout on the same PENDING row when it has no authorizationUrl', async () => {
    prismaWith({
      ...booking,
      payments: [
        {
          id: 'payment-pending-no-url',
          status: 'PENDING',
          reference: 'ref-pending',
          authorizationUrl: null,
        },
      ],
    })
    const res = await POST(requestWith({}, 'tok'), routeParams)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.reference).toBe('ref-pending')
    expect(json.authorizationUrl).toBe('https://paystack.com')
    expect(mockInitializePaystackPayment).toHaveBeenCalledWith(
      'c@test.com',
      100000,
      'ref-pending',
      'http://localhost/bookings/booking-1',
      expect.objectContaining({ bookingId: 'booking-1' })
    )
    expect(mockBookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'payment-pending-no-url' },
        data: expect.objectContaining({
          paystackRef: 'ref-1',
          authorizationUrl: 'https://paystack.com',
          status: 'PENDING',
        }),
      })
    )
  })
})
