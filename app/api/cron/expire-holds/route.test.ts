import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

import { getPrisma } from '@/lib/prisma'
import { POST } from '@/app/api/cron/expire-holds/route'
import { createNotification } from '@/lib/notifications'

const mockGetPrisma = vi.mocked(getPrisma)
const mockCreateNotification = vi.mocked(createNotification)

const mockBookingFindMany = vi.fn()
const mockBookingUpdateMany = vi.fn()
const mockBookingSlotUpdate = vi.fn()
const mockBookingPaymentUpdateMany = vi.fn()
const mockTransaction = vi.fn()

function resetMocks() {
  vi.clearAllMocks()
  mockBookingFindMany.mockReset()
  mockBookingUpdateMany.mockReset()
  mockBookingSlotUpdate.mockReset()
  mockBookingPaymentUpdateMany.mockReset()
  mockTransaction.mockReset()
}

function buildPrisma(bookings: any[]) {
  mockBookingFindMany.mockResolvedValue(bookings)
  const tx = {
    booking: { updateMany: mockBookingUpdateMany },
    bookingSlot: { update: mockBookingSlotUpdate },
    bookingPayment: { updateMany: mockBookingPaymentUpdateMany },
  }
  mockTransaction.mockImplementation(async (fn: any) => fn(tx))
  mockGetPrisma.mockReturnValue({
    booking: { findMany: mockBookingFindMany, updateMany: mockBookingUpdateMany },
    bookingSlot: { update: mockBookingSlotUpdate },
    bookingPayment: { updateMany: mockBookingPaymentUpdateMany },
    $transaction: mockTransaction,
  } as any)
}

function buildRequest(authHeader: string | null, url = 'http://localhost/api/cron/expire-holds'): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('authorization', authHeader)
  }
  return new NextRequest(url, { headers })
}

const now = new Date('2026-12-21T12:00:00Z')
const cutoff = new Date(now.getTime() - 15 * 60 * 1000)

describe('Expire Holds Cron', () => {
  beforeEach(() => {
    resetMocks()
    process.env.CRON_SECRET = 'correct-secret'
    vi.useFakeTimers().setSystemTime(now)
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.CRON_SECRET
  })

  it('returns 500 when CRON_SECRET is not set', async () => {
    delete process.env.CRON_SECRET
    const response = await POST(buildRequest('Bearer any-token'))
    const body = await response.json()
    expect(response.status).toBe(500)
    expect(body.error).toBe('Server misconfigured')
  })

  it('returns 401 when Bearer token does not match', async () => {
    const response = await POST(buildRequest('Bearer wrong-token'))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 401 when no authorization header is sent', async () => {
    const response = await POST(buildRequest(null))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 200 when authorized', async () => {
    buildPrisma([])
    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(typeof body.expired).toBe('number')
  })

  it('cancels, releases slot, and fails PENDING payments in one transaction', async () => {
    const slot = { id: 'slot-1', service: { title: 'Svc' } }
    const booking = {
      id: 'booking-1',
      status: 'PENDING',
      createdAt: cutoff,
      quantity: 1,
      slotId: 'slot-1',
      slot,
      customerId: 'customer-1',
      vendorId: 'vendor-1',
      payments: [{ id: 'payment-1', status: 'PENDING', reference: 'ref-1', paystackRef: 'ps-1' }],
    }
    buildPrisma([booking])
    mockBookingUpdateMany.mockResolvedValue({ count: 1 })

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.expired).toBe(1)

    expect(mockBookingFindMany).toHaveBeenCalledWith({
      where: {
        status: 'PENDING',
        createdAt: { lt: cutoff },
        payments: { none: { status: 'PAID', unapplied: false } },
      },
      include: {
        slot: { select: { id: true, service: { select: { title: true } } } },
        customer: { select: { id: true } },
        vendor: { select: { id: true } },
        payments: { where: { status: 'PENDING' }, select: { id: true, status: true, reference: true, paystackRef: true } },
      },
      take: 100,
    })

    // Single transaction used.
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    // Cancel only if still PENDING with no applied PAID payment.
    expect(mockBookingUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'booking-1',
        status: 'PENDING',
        payments: { none: { status: 'PAID', unapplied: false } },
      },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(now),
        cancellationReason: 'Hold expired after 15 minutes without payment',
      },
    })
    // Slot release and payment fail inside the same transaction.
    expect(mockBookingSlotUpdate).toHaveBeenCalledWith({
      where: { id: 'slot-1' },
      data: { bookedCount: { decrement: 1 }, status: 'AVAILABLE' },
    })
    expect(mockBookingPaymentUpdateMany).toHaveBeenCalledWith({
      where: { bookingId: 'booking-1', status: 'PENDING' },
      data: { status: 'FAILED' },
    })

    mockCreateNotification.mock.calls.forEach((call) => {
      expect(call[0]).not.toBe('system')
    })
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'customer-1',
      expect.anything(),
      'Booking Expired',
      expect.any(String)
    )
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'vendor-1',
      expect.anything(),
      'Booking Expired',
      expect.any(String)
    )
  })

  it('skips a booking that is no longer PENDING', async () => {
    const booking = {
      id: 'booking-1',
      status: 'PENDING',
      createdAt: cutoff,
      quantity: 1,
      slotId: 'slot-1',
      slot: { id: 'slot-1', service: { title: 'Svc' } },
      customerId: 'customer-1',
      vendorId: 'vendor-1',
      payments: [],
    }
    buildPrisma([booking])
    mockBookingUpdateMany.mockResolvedValue({ count: 0 })

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.expired).toBe(0)
    expect(body.skipped).toBe(1)
    expect(mockBookingSlotUpdate).not.toHaveBeenCalled()
    expect(mockBookingPaymentUpdateMany).not.toHaveBeenCalled()
  })

  it('fails only PENDING payments and leaves non-PENDING payments alone', async () => {
    const booking = {
      id: 'booking-1',
      status: 'PENDING',
      createdAt: cutoff,
      quantity: 1,
      slotId: 'slot-1',
      slot: { id: 'slot-1', service: { title: 'Svc' } },
      customerId: 'customer-1',
      vendorId: 'vendor-1',
      payments: [
        { id: 'payment-pending', status: 'PENDING', reference: 'ref-1', paystackRef: 'ps-1' },
        { id: 'payment-paid', status: 'PAID', reference: 'ref-2', paystackRef: 'ps-2' },
        { id: 'payment-failed', status: 'FAILED', reference: 'ref-3', paystackRef: 'ps-3' },
      ],
    }
    // The initial query only returns PENDING payments, so only the PENDING one
    // is failed inside the transaction.
    buildPrisma([{ ...booking, payments: [booking.payments[0]] }])
    mockBookingUpdateMany.mockResolvedValue({ count: 1 })

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.expired).toBe(1)
    expect(mockBookingPaymentUpdateMany).toHaveBeenCalledTimes(1)
    expect(mockBookingPaymentUpdateMany).toHaveBeenCalledWith({
      where: { bookingId: 'booking-1', status: 'PENDING' },
      data: { status: 'FAILED' },
    })
  })

  it('notifies customer and vendor after a successful expiry', async () => {
    const booking = {
      id: 'booking-1',
      status: 'PENDING',
      createdAt: cutoff,
      quantity: 1,
      slotId: 'slot-1',
      slot: { id: 'slot-1', service: { title: 'Svc' } },
      customerId: 'customer-1',
      vendorId: 'vendor-1',
      payments: [],
    }
    buildPrisma([booking])
    mockBookingUpdateMany.mockResolvedValue({ count: 1 })

    await POST(buildRequest('Bearer correct-secret'))
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'customer-1',
      expect.anything(),
      'Booking Expired',
      expect.any(String)
    )
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'vendor-1',
      expect.anything(),
      'Booking Expired',
      expect.any(String)
    )
  })
})
