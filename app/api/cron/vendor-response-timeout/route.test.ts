import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  createNotification: vi.fn(),
  bookingRefundClaimCreate: vi.fn(),
  bookingUpdateMany: vi.fn(),
  bookingSlotUpdate: vi.fn(),
  bookingStatusHistoryCreate: vi.fn(),
  bookingFindMany: vi.fn(),
  transaction: vi.fn(),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: mocks.createNotification,
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/feature-flags', () => ({
  getVendorResponseHours: vi.fn(() => 24),
}))

import { getPrisma } from '@/lib/prisma'
import { POST } from '@/app/api/cron/vendor-response-timeout/route'

const mockGetPrisma = vi.mocked(getPrisma)

function resetMocks() {
  vi.clearAllMocks()
}

function buildRequest(authHeader: string | null, url = 'http://localhost/api/cron/vendor-response-timeout'): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('authorization', authHeader)
  }
  return new NextRequest(url, { headers })
}

const baseBooking = {
  id: 'booking-1',
  customerId: 'customer-1',
  vendorId: 'vendor-1',
  status: 'PENDING',
  updatedAt: new Date('2026-12-20T11:00:00Z'),
  slotId: 'slot-1',
  quantity: 1,
  slot: { id: 'slot-1', service: { title: 'Service' } },
  customer: { id: 'customer-1' },
  vendor: { id: 'vendor-1' },
  service: { bookingMode: 'REQUEST' },
}

function makeBooking(overrides: Record<string, unknown> = {}) {
  return {
    ...baseBooking,
    ...overrides,
    payments: overrides.payments ?? [
      { id: 'payment-1', status: 'PAID', type: 'DEPOSIT', amount: 100, currency: 'GHS', unapplied: false, paidAt: new Date('2026-12-20T10:00:00Z') },
      { id: 'payment-2', status: 'PAID', type: 'DEPOSIT', amount: 50, currency: 'GHS', unapplied: true, paidAt: new Date('2026-12-20T11:30:00Z') },
    ],
  }
}

describe('Vendor Response Timeout Cron', () => {
  // Mutable store that the findMany mock filters against, so tests can
  // exercise the paidAt-based clocking logic rather than just trusting
  // whatever mockResolvedValue returns.
  let bookings: typeof baseBooking[]

  beforeEach(() => {
    resetMocks()
    process.env.CRON_SECRET = 'correct-secret'
    bookings = [makeBooking()]

    mocks.transaction.mockImplementation(async (fn: any) => {
      const tx = {
        booking: { updateMany: mocks.bookingUpdateMany },
        bookingSlot: { update: mocks.bookingSlotUpdate },
        bookingStatusHistory: { create: mocks.bookingStatusHistoryCreate },
        bookingRefundClaim: { create: mocks.bookingRefundClaimCreate },
      }
      return fn(tx)
    })

    mocks.bookingUpdateMany.mockResolvedValue({ count: 1 })
    mocks.bookingSlotUpdate.mockResolvedValue({})
    mocks.bookingStatusHistoryCreate.mockResolvedValue({ id: 'history-1' })
    mocks.bookingRefundClaimCreate.mockResolvedValue({ id: 'claim-1' })
    mocks.createNotification.mockResolvedValue({})

    mockGetPrisma.mockReturnValue({
      $transaction: mocks.transaction,
      booking: {
        findMany: mocks.bookingFindMany.mockImplementation(async (args: any) => {
          const cutoff = args.where.payments.some.paidAt.lt
          return bookings.filter((b) =>
            b.status === 'PENDING' &&
            b.service.bookingMode === 'REQUEST' &&
            b.payments.some((p: any) => p.status === 'PAID' && !p.unapplied && new Date(p.paidAt) < new Date(cutoff))
          )
        }),
      },
    } as any)

    vi.useFakeTimers().setSystemTime(new Date('2026-12-21T12:00:00Z'))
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

  it('returns 200 when authorized with no bookings', async () => {
    bookings = []
    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.timedOut).toBe(0)
    expect(body.skipped).toBe(0)
    expect(body.failed).toBe(0)
  })

  it('cancels timed-out booking, releases slot, and creates refund claim in one transaction', async () => {
    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.timedOut).toBe(1)

    expect(mocks.transaction).toHaveBeenCalledTimes(1)

    expect(mocks.bookingUpdateMany).toHaveBeenCalledWith({
      where: { id: 'booking-1', status: 'PENDING' },
      data: {
        status: 'CANCELLED',
        cancelledAt: expect.any(Date),
        cancellationReason: 'Cancelled by vendor: did not respond within 24 hours',
      },
    })

    // Status history is written inside the same transaction so payouts treat
    // this as a vendor cancellation and pay the vendor nothing.
    expect(mocks.bookingStatusHistoryCreate).toHaveBeenCalledWith({
      data: {
        bookingId: 'booking-1',
        status: 'CANCELLED',
        changedBy: 'vendor-1',
        actorType: 'VENDOR',
        notes: 'Vendor did not respond within 24 hours',
        metadata: undefined,
      },
    })

    expect(mocks.bookingSlotUpdate).toHaveBeenCalledWith({
      where: { id: 'slot-1' },
      data: {
        bookedCount: { decrement: 1 },
        status: 'AVAILABLE',
      },
    })

    expect(mocks.bookingRefundClaimCreate).toHaveBeenCalledWith({
      data: {
        bookingId: 'booking-1',
        claimToken: expect.stringContaining('refund-booking-1-'),
        claimedAt: expect.any(String),
        intent: expect.objectContaining({
          outcome: 'VENDOR_TIMEOUT',
          amountDueGhs: 100,
          reason: 'Vendor did not respond within 24 hours',
        }),
        progress: {},
      },
    })

    expect(mocks.createNotification).toHaveBeenCalledTimes(3)
  })

  it('is safe to run twice: second run skips because booking is no longer PENDING', async () => {
    mocks.bookingUpdateMany.mockResolvedValue({ count: 1 })

    await POST(buildRequest('Bearer correct-secret'))
    expect(mocks.transaction).toHaveBeenCalledTimes(1)

    mocks.bookingUpdateMany.mockResolvedValue({ count: 0 })
    mocks.transaction.mockClear()

    await POST(buildRequest('Bearer correct-secret'))
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
    expect(mocks.bookingRefundClaimCreate).toHaveBeenCalledTimes(1)
  })

  it('counts only applied PAID payments, not unapplied duplicates', async () => {
    await POST(buildRequest('Bearer correct-secret'))

    expect(mocks.bookingRefundClaimCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          intent: expect.objectContaining({ amountDueGhs: 100 }),
        }),
      })
    )
  })

  it('includes BALANCE as well as DEPOSIT in the refund amount', async () => {
    bookings = [makeBooking({ payments: [
      { id: 'payment-1', status: 'PAID', type: 'DEPOSIT', amount: 40, currency: 'GHS', unapplied: false, paidAt: new Date('2026-12-20T10:00:00Z') },
      { id: 'payment-2', status: 'PAID', type: 'BALANCE', amount: 60, currency: 'GHS', unapplied: false, paidAt: new Date('2026-12-20T11:00:00Z') },
    ] })]

    await POST(buildRequest('Bearer correct-secret'))

    expect(mocks.bookingRefundClaimCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          intent: expect.objectContaining({ amountDueGhs: 100 }),
        }),
      })
    )
  })

  it('measures the timeout clock from paidAt, not updatedAt', async () => {
    await POST(buildRequest('Bearer correct-secret'))

    expect(mocks.bookingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          payments: expect.objectContaining({
            some: expect.objectContaining({
              paidAt: expect.objectContaining({ lt: expect.any(Date) }),
              status: 'PAID',
              unapplied: false,
            }),
          }),
          status: 'PENDING',
        }),
      })
    )
  })

  it('editing the booking does not extend the vendor timeout deadline', async () => {
    bookings = [makeBooking({ updatedAt: new Date('2026-12-21T11:59:00Z') })]

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.timedOut).toBe(1)
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
  })

  it('does not time out a booking whose payment was made within the window', async () => {
    bookings = [makeBooking({ payments: [{ id: 'payment-1', status: 'PAID', type: 'DEPOSIT', amount: 100, currency: 'GHS', unapplied: false, paidAt: new Date('2026-12-21T11:00:00Z') }] })]

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.timedOut).toBe(0)
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})
