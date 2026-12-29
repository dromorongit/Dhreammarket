import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/booking', () => ({
  getBookingById: vi.fn(),
  confirmBooking: vi.fn(),
  cancelBooking: vi.fn(),
  completeBooking: vi.fn(),
  markNoShow: vi.fn(),
  checkInBooking: vi.fn(),
  rescheduleBooking: vi.fn(),
  disputeBooking: vi.fn(),
  declineBooking: vi.fn(),
  refundBooking: vi.fn(),
}))

vi.mock('@/lib/booking/state-machine', () => ({
  getAllowedActions: vi.fn(() => []),
  getActorFromRole: vi.fn(() => 'CUSTOMER'),
}))

vi.mock('@/lib/booking/validation', () => ({
  cancelBookingSchema: { safeParse: vi.fn(() => ({ success: true, data: { reason: 'x' } })) },
  transitionBookingSchema: { safeParse: vi.fn((body: any) => ({ success: true, data: body })) },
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
import {
  getBookingById,
  confirmBooking,
  cancelBooking,
  completeBooking,
  markNoShow,
  checkInBooking,
  rescheduleBooking,
  disputeBooking,
  declineBooking,
  refundBooking,
} from '@/lib/booking'

const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockGetBookingById = vi.mocked(getBookingById)
const mockConfirmBooking = vi.mocked(confirmBooking)
const mockCancelBooking = vi.mocked(cancelBooking)
const mockCompleteBooking = vi.mocked(completeBooking)
const mockMarkNoShow = vi.mocked(markNoShow)
const mockCheckInBooking = vi.mocked(checkInBooking)
const mockRescheduleBooking = vi.mocked(rescheduleBooking)
const mockDisputeBooking = vi.mocked(disputeBooking)
const mockDeclineBooking = vi.mocked(declineBooking)
const mockRefundBooking = vi.mocked(refundBooking)

const booking = {
  id: 'booking-1',
  customerId: 'customer-1',
  vendorId: 'vendor-1',
  status: 'PENDING',
  source: 'ONLINE',
  bookingMode: 'INSTANT',
  payments: [],
  slot: { startAt: new Date() },
}

function postRequestWith(body: unknown, token = 'tok') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url: 'http://localhost/api/bookings/booking-1/transition',
    json: async () => body,
    method: 'POST',
  } as any
}

const routeParams = { params: { id: 'booking-1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockGetBookingById.mockResolvedValue(booking)
})

describe('POST /api/bookings/[id]/transition', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'cancel' }, null), routeParams)
    expect(res.status).toBe(401)
  })

  it('rejects another customer canceling someone else booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-2', role: 'CUSTOMER' })
    mockCancelBooking.mockResolvedValue({ booking: null, error: 'Forbidden' })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'cancel' }), routeParams)
    expect(res.status).not.toBe(200)
    expect(mockCancelBooking).toHaveBeenCalledWith('booking-1', 'customer-2', 'CUSTOMER', undefined, expect.anything())
  })

  it('rejects another vendor completing someone else booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-2', role: 'VENDOR' })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'complete' }), routeParams)
    expect(res.status).not.toBe(200)
    expect(mockCompleteBooking).not.toHaveBeenCalled()
  })

  it('rejects another vendor marking no-show on someone else booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-2', role: 'VENDOR' })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'no-show' }), routeParams)
    expect(res.status).not.toBe(200)
    expect(mockMarkNoShow).not.toHaveBeenCalled()
  })

  it('rejects non-admin confirming booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'confirm' }), routeParams)
    expect(res.status).not.toBe(200)
    expect(mockConfirmBooking).not.toHaveBeenCalled()
  })

  it('rejects another customer rescheduling someone else booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-2', role: 'CUSTOMER' })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'reschedule', newSlotId: 'slot-2' }), routeParams)
    expect(res.status).not.toBe(200)
    expect(mockRescheduleBooking).not.toHaveBeenCalled()
  })

  it('rejects another customer disputing someone else booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-2', role: 'CUSTOMER' })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'dispute', reason: 'x' }), routeParams)
    expect(res.status).not.toBe(200)
    expect(mockDisputeBooking).not.toHaveBeenCalled()
  })

  it('rejects another vendor declining someone else booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-2', role: 'VENDOR' })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'decline', reason: 'x' }), routeParams)
    expect(res.status).not.toBe(200)
    expect(mockDeclineBooking).not.toHaveBeenCalled()
  })

  it('rejects non-admin refunding booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'refund', reason: 'x' }), routeParams)
    expect(res.status).not.toBe(200)
    expect(mockRefundBooking).not.toHaveBeenCalled()
  })

  it('rejects another vendor checking in someone else booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-2', role: 'VENDOR' })
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'check-in' }), routeParams)
    expect(res.status).not.toBe(200)
    expect(mockCheckInBooking).not.toHaveBeenCalled()
  })

  it('429 when rate limit exceeded for transition', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const { POST } = await import('@/app/api/bookings/[id]/transition/route')
    const res = await POST(postRequestWith({ action: 'cancel' }), routeParams)
    expect(res.status).toBe(429)
  })
})
