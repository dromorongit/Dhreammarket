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

vi.mock('@/lib/booking/settle-payment', () => ({
  settleBookingPayment: vi.fn(),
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
import { settleBookingPayment } from '@/lib/booking/settle-payment'
import { GET } from '@/app/api/bookings/[id]/payment-status/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockVerifyPaystackPayment = vi.mocked(verifyPaystackPayment)
const mockSettleBookingPayment = vi.mocked(settleBookingPayment)

const booking = {
  id: 'booking-1',
  serviceId: 'service-1',
  customerId: 'customer-1',
  vendorId: 'vendor-1',
  status: 'PENDING',
}

const payment = {
  id: 'payment-1',
  reference: 'ref-1',
  paystackRef: 'ref-1',
  status: 'PENDING',
  paidAt: null,
  unapplied: false,
  amount: '50.00',
}

function requestWith(token = 'tok', url = 'http://localhost/api/bookings/booking-1/payment-status', reference?: string) {
  const u = reference ? `${url}?reference=${reference}` : url
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url: u,
    method: 'GET',
  } as any
}

// This route types params as Promise<{ id: string }>
const routeParams = { params: Promise.resolve({ id: 'booking-1' }) }

function prismaWith(bookingResult: any, paymentResult: any = null, freshPaymentResult: any = null) {
  mockGetPrisma.mockReturnValue({
    booking: { findUnique: vi.fn(async () => bookingResult) },
    bookingPayment: {
      findFirst: vi.fn(async () => paymentResult),
      findUnique: vi.fn(async () => freshPaymentResult),
    },
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  mockVerifyPaystackPayment.mockResolvedValue({ status: true, data: { status: 'success', amount: 5000, currency: 'GHS' } } as any)
  mockSettleBookingPayment.mockResolvedValue({ settled: true, action: 'UNCHANGED' })
  prismaWith(booking, payment)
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

describe('payment status outcomes', () => {
  it('returns PAID for a paid payment without calling Paystack', async () => {
    prismaWith(booking, { ...payment, status: 'PAID', unapplied: false, paidAt: '2026-01-01T00:00:00Z' })
    const res = await GET(requestWith('tok', undefined, 'ref-1'), routeParams)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.status).toBe('PAID')
    expect(json.amount).toBe('50.00')
    expect(json.serviceId).toBe('service-1')
    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })

  it('returns REVIEW for a paid but unapplied payment', async () => {
    prismaWith(booking, { ...payment, status: 'PAID', unapplied: true })
    const res = await GET(requestWith('tok', undefined, 'ref-1'), routeParams)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.status).toBe('REVIEW')
    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
  })

  it('returns PENDING when Paystack still reports pending', async () => {
    mockVerifyPaystackPayment.mockResolvedValue({ status: true, data: { status: 'pending', amount: 5000, currency: 'GHS' } } as any)
    mockSettleBookingPayment.mockResolvedValue({ settled: true, action: 'UNCHANGED' })
    prismaWith(booking, payment, { ...payment, status: 'PENDING', paidAt: null })
    const res = await GET(requestWith('tok', undefined, 'ref-1'), routeParams)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.status).toBe('PENDING')
    expect(mockSettleBookingPayment).toHaveBeenCalledWith('ref-1', expect.anything(), expect.anything())
  })

  it('returns FAILED when Paystack reports a terminal failure', async () => {
    mockVerifyPaystackPayment.mockResolvedValue({ status: true, data: { status: 'failed', amount: 5000, currency: 'GHS' } } as any)
    mockSettleBookingPayment.mockResolvedValue({ settled: true, action: 'UNCHANGED' })
    prismaWith(booking, payment, { ...payment, status: 'PENDING', paidAt: null })
    const res = await GET(requestWith('tok', undefined, 'ref-1'), routeParams)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.status).toBe('FAILED')
  })

  it('returns NO_PAYMENT for a reference that belongs to no payment on this booking', async () => {
    prismaWith(booking, null)
    const res = await GET(requestWith('tok', undefined, 'ref-other'), routeParams)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.status).toBe('NO_PAYMENT')
    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })

  it('returns NO_PAYMENT for a wrong booking reference (reference unknown to this booking)', async () => {
    mockGetPrisma.mockReturnValue({
      booking: { findUnique: vi.fn(async () => booking) },
      bookingPayment: {
        findFirst: vi.fn(async () => null),
        findUnique: vi.fn(async () => null),
      },
    } as any)
    const res = await GET(requestWith('tok', undefined, 'some-other-booking-ref'), routeParams)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.status).toBe('NO_PAYMENT')
  })
})
