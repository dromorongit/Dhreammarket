import { describe, it, expect, vi, beforeEach } from 'vitest'
import { getPrisma } from '@/lib/prisma'

const bookingFindUnique = vi.fn()
const serviceReviewCreate = vi.fn()
const serviceReviewAggregate = vi.fn()
const storeUpdate = vi.fn()

const mTransaction = vi.fn(async (fn: any) => {
  const tx = {
    serviceReview: { create: serviceReviewCreate, aggregate: serviceReviewAggregate },
    store: { update: storeUpdate },
  }
  return fn(tx)
})

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    booking: { findUnique: bookingFindUnique },
    $transaction: mTransaction,
  }),
}))

const verifyTokenMock = vi.fn()
vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: verifyTokenMock,
}))

vi.mock('@/lib/sanitize', () => ({
  sanitizeUserContent: (text: string) => text,
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

const now = new Date()
const completedAt = new Date(now.getTime() - 10 * 86400000) // 10 days ago (within 30-day window)

function buildBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    storeId: 'store-1',
    serviceId: 'service-1',
    customerId: 'customer-1',
    vendorId: 'vendor-1',
    status: 'COMPLETED',
    source: 'ONLINE',
    completedAt,
    createdAt: new Date(now.getTime() - 12 * 86400000),
    dispute: null,
    payments: [{ id: 'p-1', type: 'DEPOSIT', status: 'PAID' }],
    serviceReviews: [],
    service: { id: 'service-1', title: 'Service' },
    store: { id: 'store-1' },
    ...overrides,
  } as any
}

function requestWith(token: string | null, body: unknown) {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    json: async () => body,
    url: 'http://localhost/api/bookings/booking-1/review',
    method: 'POST',
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  verifyTokenMock.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  bookingFindUnique.mockResolvedValue(buildBooking())
  serviceReviewCreate.mockResolvedValue({ id: 'review-1', bookingId: 'booking-1', isVerifiedPurchase: true })
  serviceReviewAggregate.mockResolvedValue({ _count: { _all: 2 }, _avg: { rating: 4.5 } })
  storeUpdate.mockResolvedValue({ id: 'store-1', averageRating: 4.5, reviewCount: 2 })
})

describe('POST /api/bookings/[id]/review', () => {
  it('401 when no token', async () => {
    verifyTokenMock.mockResolvedValue({ authenticated: false })
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith(null, { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(401)
  })

  it('403 when not a customer', async () => {
    verifyTokenMock.mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(403)
  })

  it('404 when booking not found', async () => {
    bookingFindUnique.mockResolvedValue(null)
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(404)
  })

  it('403 when not the booking customer', async () => {
    bookingFindUnique.mockResolvedValue(buildBooking({ customerId: 'other-customer' }))
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(403)
  })

  it('400 when booking not completed', async () => {
    bookingFindUnique.mockResolvedValue(buildBooking({ status: 'CONFIRMED', completedAt: null }))
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(400)
  })

  it('400 when deposit not paid online', async () => {
    bookingFindUnique.mockResolvedValue(buildBooking({ payments: [{ id: 'p-1', type: 'DEPOSIT', status: 'PENDING' }] }))
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(400)
  })

  it('400 when deposit paid but booking not online source', async () => {
    bookingFindUnique.mockResolvedValue(buildBooking({ source: 'WALK_IN', payments: [{ id: 'p-1', type: 'DEPOSIT', status: 'PAID' }] }))
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(400)
  })

  it('400 when dispute is open', async () => {
    bookingFindUnique.mockResolvedValue(buildBooking({ dispute: { id: 'd-1', status: 'OPEN' } }))
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(400)
  })

  it('400 when outside 30-day review window', async () => {
    const old = new Date('2026-01-01T10:00:00Z')
    bookingFindUnique.mockResolvedValue(buildBooking({ completedAt: old }))
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(400)
  })

  it('400 when already reviewed this booking', async () => {
    bookingFindUnique.mockResolvedValue(buildBooking({ serviceReviews: [{ id: 'r-1' }] }))
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(400)
  })

  it('400 on invalid rating or short comment', async () => {
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    expect((await POST(requestWith('tok', { rating: 6, comment: 'Great service' }), { params: { id: 'booking-1' } })).status).toBe(400)
    expect((await POST(requestWith('tok', { rating: 5, comment: 'no' }), { params: { id: 'booking-1' } })).status).toBe(400)
    expect((await POST(requestWith('tok', { comment: 'Great service' }), { params: { id: 'booking-1' } })).status).toBe(400)
  })

  it('201 creates verified purchase review linked to booking and recalculates store rating in transaction', async () => {
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service experience' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.review.isVerifiedPurchase).toBe(true)
    expect(body.review.bookingId).toBe('booking-1')

    expect(serviceReviewCreate).toHaveBeenCalledWith({
      data: {
        serviceId: 'service-1',
        userId: 'customer-1',
        bookingId: 'booking-1',
        rating: 5,
        comment: 'Great service experience',
        isVerifiedPurchase: true,
        isApproved: true,
        isHidden: false,
      },
    })
    expect(serviceReviewAggregate).toHaveBeenCalledWith({
      where: { booking: { storeId: 'store-1' }, isApproved: true, isHidden: false },
      _count: { _all: true },
      _avg: { rating: true },
    })
    expect(storeUpdate).toHaveBeenCalledWith({
      where: { id: 'store-1' },
      data: { averageRating: 4.5, reviewCount: 2 },
    })
  })

  it('allows review when dispute resolved (not open)', async () => {
    bookingFindUnique.mockResolvedValue(buildBooking({ dispute: { id: 'd-1', status: 'RESOLVED_VENDOR' } }))
    const { POST } = await import('@/app/api/bookings/[id]/review/route')
    const res = await POST(requestWith('tok', { rating: 5, comment: 'Great service experience' }), { params: { id: 'booking-1' } })
    expect(res.status).toBe(201)
  })
})
