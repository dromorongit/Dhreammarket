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

vi.mock('@/lib/booking/payments', () => ({
  getBookingPaymentByReference: vi.fn(),
}))

vi.mock('@/lib/booking/settle-payment', () => ({
  settleBookingPayment: vi.fn(),
}))

vi.mock('@/lib/booking/validation', () => ({
  verifyPaymentSchema: { safeParse: vi.fn(() => ({ success: true, data: { reference: 'ref-1' } })) },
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

import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit, resetRateLimitStore } from '@/lib/rate-limit'
import { verifyPaystackPayment } from '@/lib/paystack'
import { getBookingPaymentByReference } from '@/lib/booking/payments'
import { settleBookingPayment } from '@/lib/booking/settle-payment'
import { GET, POST } from '@/app/api/bookings/[id]/payment/route'

const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockVerifyPaystackPayment = vi.mocked(verifyPaystackPayment)
const mockGetBookingPaymentByReference = vi.mocked(getBookingPaymentByReference)
const mockSettleBookingPayment = vi.mocked(settleBookingPayment)

const payment = {
  id: 'payment-1',
  reference: 'ref-1',
  status: 'PAID',
  bookingId: 'booking-1',
  booking: { id: 'booking-1', customerId: 'customer-1', vendorId: 'vendor-1' },
}

function getRequestWith(token = 'tok', url = 'http://localhost/api/bookings/booking-1/payment?reference=ref-1') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url,
    method: 'GET',
  } as any
}

function postRequestWith(body: unknown, token = 'tok', url = 'http://localhost/api/bookings/booking-1/payment') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url,
    json: async () => body,
    method: 'POST',
  } as any
}

const routeParams = { params: { id: 'booking-1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  mockGetBookingPaymentByReference.mockResolvedValue(payment)
  mockVerifyPaystackPayment.mockResolvedValue({ status: true, data: { status: 'success', amount: 5000, currency: 'GHS' } } as any)
  mockSettleBookingPayment.mockResolvedValue({ settled: true, action: 'PAID_AND_CONFIRMED', payment, booking: payment.booking })
})

describe('GET /api/bookings/[id]/payment', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await GET(getRequestWith(null), routeParams)
    expect(res.status).toBe(401)
  })

  it('403 when not a party to the booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'stranger-2', role: 'CUSTOMER' })
    const res = await GET(getRequestWith('tok'), routeParams)
    expect(res.status).toBe(403)
  })

  it('429 when rate limit exceeded for payment GET', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const res = await GET(getRequestWith('tok'), routeParams)
    expect(res.status).toBe(429)
  })
})

describe('POST /api/bookings/[id]/payment', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await POST(postRequestWith({ reference: 'ref-1' }, null), routeParams)
    expect(res.status).toBe(401)
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })

  it('403 when another customer', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-2', role: 'CUSTOMER' })
    const res = await POST(postRequestWith({ reference: 'ref-1' }), routeParams)
    expect(res.status).toBe(403)
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })

  it('404 and never settles when the reference belongs to another booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
    mockGetBookingPaymentByReference.mockResolvedValue({
      ...payment,
      booking: { ...payment.booking, id: 'booking-2' },
    })
    const res = await POST(postRequestWith({ reference: 'ref-1' }), routeParams)
    expect(res.status).toBe(404)
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })

  it('404 when the payment does not exist', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
    mockGetBookingPaymentByReference.mockResolvedValue(null)
    const res = await POST(postRequestWith({ reference: 'ref-1' }), routeParams)
    expect(res.status).toBe(404)
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })

  it('200 for the booking customer and settles via settleBookingPayment', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
    const res = await POST(postRequestWith({ reference: 'ref-1' }), routeParams)
    expect(res.status).toBe(200)
    expect(mockVerifyPaystackPayment).toHaveBeenCalledWith('ref-1')
    expect(mockSettleBookingPayment).toHaveBeenCalledWith('ref-1', expect.objectContaining({ data: expect.objectContaining({ status: 'success' }) }), expect.anything())
  })

  it('200 for an admin and settles via settleBookingPayment', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'admin-1', role: 'ADMIN' })
    const res = await POST(postRequestWith({ reference: 'ref-1' }), routeParams)
    expect(res.status).toBe(200)
    expect(mockSettleBookingPayment).toHaveBeenCalledWith('ref-1', expect.anything(), expect.anything())
  })

  it('429 when rate limit exceeded for payment POST', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const res = await POST(postRequestWith({ reference: 'ref-1' }), routeParams)
    expect(res.status).toBe(429)
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })
})
