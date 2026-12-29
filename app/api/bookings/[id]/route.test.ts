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
}))

vi.mock('@/lib/booking/state-machine', () => ({
  getAllowedActions: vi.fn(() => []),
  getActorFromRole: vi.fn(() => 'CUSTOMER'),
}))

vi.mock('@/lib/booking/validation', () => ({
  cancelBookingSchema: { safeParse: vi.fn(() => ({ success: true, data: { reason: 'x' } })) },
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
import { getBookingById, confirmBooking, cancelBooking, completeBooking, markNoShow } from '@/lib/booking'
import { getAllowedActions, getActorFromRole } from '@/lib/booking/state-machine'

const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockGetBookingById = vi.mocked(getBookingById)
const mockConfirmBooking = vi.mocked(confirmBooking)
const mockCancelBooking = vi.mocked(cancelBooking)
const mockCompleteBooking = vi.mocked(completeBooking)
const mockMarkNoShow = vi.mocked(markNoShow)
const mockGetAllowedActions = vi.mocked(getAllowedActions)
const mockGetActorFromRole = vi.mocked(getActorFromRole)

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

function requestWith(body: unknown, token = 'tok') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url: 'http://localhost/api/bookings/booking-1',
    json: async () => body,
    method: 'PATCH',
  } as any
}

function getRequestWith(token = 'tok') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url: 'http://localhost/api/bookings/booking-1',
    method: 'GET',
  } as any
}

const routeParams = { params: Promise.resolve({ id: 'booking-1' }) }

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  mockGetBookingById.mockResolvedValue(booking)
  mockConfirmBooking.mockResolvedValue({ booking })
  mockCancelBooking.mockResolvedValue({ booking })
  mockCompleteBooking.mockResolvedValue({ booking })
  mockMarkNoShow.mockResolvedValue({ booking })
  mockGetAllowedActions.mockReturnValue([])
  mockGetActorFromRole.mockReturnValue('CUSTOMER')
})

describe('GET /api/bookings/[id]', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const { GET } = await import('@/app/api/bookings/[id]/route')
    const res = await GET(getRequestWith(null), routeParams)
    expect(res.status).toBe(401)
  })

  it('403 when not a party to the booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'stranger-2', role: 'CUSTOMER' })
    const { GET } = await import('@/app/api/bookings/[id]/route')
    const res = await GET(getRequestWith('tok'), routeParams)
    expect(res.status).toBe(403)
  })
})

describe('PATCH /api/bookings/[id]', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const { PATCH } = await import('@/app/api/bookings/[id]/route')
    const res = await PATCH(requestWith({ action: 'cancel' }, null), routeParams)
    expect(res.status).toBe(401)
  })

  it('400 when another customer cancels someone else booking (reject + no write)', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-2', role: 'CUSTOMER' })
    mockCancelBooking.mockResolvedValue({ booking: null, error: 'Forbidden' })
    const { PATCH } = await import('@/app/api/bookings/[id]/route')
    const res = await PATCH(requestWith({ action: 'cancel' }), routeParams)
    expect(res.status).toBe(400)
    expect(mockCancelBooking).toHaveBeenCalledWith('booking-1', 'customer-2', 'CUSTOMER', 'x', expect.anything())
  })

  it('400 when another vendor completes someone else booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-2', role: 'VENDOR' })
    const { PATCH } = await import('@/app/api/bookings/[id]/route')
    const res = await PATCH(requestWith({ action: 'complete' }), routeParams)
    expect(res.status).toBe(400)
    expect(mockCompleteBooking).not.toHaveBeenCalled()
  })

  it('400 when another vendor marks no-show on someone else booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-2', role: 'VENDOR' })
    const { PATCH } = await import('@/app/api/bookings/[id]/route')
    const res = await PATCH(requestWith({ action: 'no-show' }), routeParams)
    expect(res.status).toBe(400)
    expect(mockMarkNoShow).not.toHaveBeenCalled()
  })

  it('400 when non-admin confirms booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
    const { PATCH } = await import('@/app/api/bookings/[id]/route')
    const res = await PATCH(requestWith({ action: 'confirm' }), routeParams)
    expect(res.status).toBe(400)
    expect(mockConfirmBooking).not.toHaveBeenCalled()
  })

  it('429 when rate limit exceeded for booking PATCH', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const { PATCH } = await import('@/app/api/bookings/[id]/route')
    const res = await PATCH(requestWith({ action: 'cancel' }), routeParams)
    expect(res.status).toBe(429)
  })
})
