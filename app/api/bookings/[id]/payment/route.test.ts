import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/booking/payments', () => ({
  verifyBookingPayment: vi.fn(),
  getBookingPaymentByReference: vi.fn(),
}))

vi.mock('@/lib/booking/validation', () => ({
  verifyPaymentSchema: { safeParse: vi.fn(() => ({ success: true, data: { reference: 'ref-1' } })) },
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

import { verifyToken } from '@/lib/auth-middleware'
import { verifyBookingPayment, getBookingPaymentByReference } from '@/lib/booking/payments'
import { GET, POST } from '@/app/api/bookings/[id]/payment/route'

const mockVerifyToken = vi.mocked(verifyToken)
const mockVerifyBookingPayment = vi.mocked(verifyBookingPayment)
const mockGetBookingPaymentByReference = vi.mocked(getBookingPaymentByReference)

const payment = {
  id: 'payment-1',
  reference: 'ref-1',
  status: 'PAID',
  bookingId: 'booking-1',
  booking: { customerId: 'customer-1', vendorId: 'vendor-1' },
}

function getRequestWith(token = 'tok', url = 'http://localhost/api/bookings/booking-1/payment?reference=ref-1') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url,
    method: 'GET',
  } as any
}

function postRequestWith(body: unknown, url = 'http://localhost/api/bookings/booking-1/payment') {
  return {
    cookies: { get: vi.fn(() => ({ value: 'tok' })) },
    url,
    json: async () => body,
    method: 'POST',
  } as any
}

const routeParams = { params: { id: 'booking-1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  mockGetBookingPaymentByReference.mockResolvedValue(payment)
  mockVerifyBookingPayment.mockResolvedValue({ payment, booking: {}, error: null })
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
})

describe('POST /api/bookings/[id]/payment (no caller auth at route level)', () => {
  it('calls verifyBookingPayment with the reference', async () => {
    const res = await POST(postRequestWith({ reference: 'ref-1' }), routeParams)
    expect(res.status).toBe(200)
    expect(mockVerifyBookingPayment).toHaveBeenCalledWith('ref-1', expect.anything())
  })

  it('works without any token (POST has no route-level auth check)', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await POST(postRequestWith({ reference: 'ref-1' }), routeParams)
    expect(res.status).toBe(200)
    expect(mockVerifyBookingPayment).toHaveBeenCalledWith('ref-1', expect.anything())
  })
})
