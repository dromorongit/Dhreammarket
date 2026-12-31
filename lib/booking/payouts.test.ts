import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Prisma } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  bookingFindMany: vi.fn(),
  vendorPayoutFindMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    booking: { findMany: mocks.bookingFindMany },
    vendorPayout: { findMany: mocks.vendorPayoutFindMany },
  }),
}))

vi.mock('@/lib/revenue', () => ({
  getCommissionRate: vi.fn().mockResolvedValue(0.1),
}))

vi.mock('@/lib/feature-flags', () => ({
  getDisputeWindowHours: vi.fn(() => 48),
}))

const vendorId = 'vendor_1'
let vendorPayoutSeed: any[] = []
const past = new Date('2020-01-01T00:00:00Z') // well outside the 48h dispute window
const withinWindow = new Date(Date.now() - 24 * 60 * 60 * 1000) // 24h ago, still inside the 48h window
const lateCancelAt = new Date('2020-01-02T00:00:00Z') // 10h before start, outside the 48h window
const startAt = new Date('2020-01-02T10:00:00Z')

function paidPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'payment_1',
    status: 'PAID',
    amount: new Prisma.Decimal('100.00'),
    currency: 'GHS',
    paystackRef: 'PS-1',
    paystackRefundRef: null,
    refundedAmount: new Prisma.Decimal('0.00'),
    ...overrides,
  } as any
}

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking_1',
    storeId: 'store_1',
    vendorId,
    totalAmount: new Prisma.Decimal('100.00'),
    currency: 'GHS',
    source: 'ONLINE',
    status: 'COMPLETED',
    completedAt: past,
    cancelledAt: null,
    noShowAt: null,
    refundedAt: null,
    startAt,
    policySnapshot: {
      cancelWindowHours: 24,
      cancelRefundPct: 100,
      lateCancelWindowHours: 2,
      lateCancelRefundPct: 50,
      noShowRefundPct: 0,
      providerNoShowRefundPct: 100,
    },
    payments: [paidPayment()],
    statusHistory: [],
    vendorPenalties: [],
    dispute: null,
    refundClaims: [],
    ...overrides,
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  vendorPayoutSeed = []
  mocks.vendorPayoutFindMany.mockImplementation(async ({ where }: any = {}) => {
    let result = vendorPayoutSeed
    if (where?.status?.notIn) {
      result = result.filter((p) => !where.status.notIn.includes(p.status))
    }
    return result
  })
})

describe('getPayoutEligibleBookings', () => {
  it('queries ONLINE source, eligible statuses, and no open dispute', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    mocks.bookingFindMany.mockResolvedValue([])
    await getPayoutEligibleBookings(vendorId)

    const arg = mocks.bookingFindMany.mock.calls[0]?.[0]
    expect(arg.where.vendorId).toBe(vendorId)
    expect(arg.where.source).toBe('ONLINE')
    expect(arg.where.status.in).toEqual(expect.arrayContaining(['COMPLETED', 'CANCELLED', 'NO_SHOW', 'REFUNDED']))
    // Must exclude OPEN/UNDER_REVIEW disputes while ALSO including bookings
    // with no dispute row at all (a plain NOT: { status: ... } would drop them).
    expect(arg.where.OR).toEqual([
      { dispute: null },
      { dispute: { status: { not: { in: ['OPEN', 'UNDER_REVIEW'] } } } },
    ])
    expect(arg.include.payments).toBeDefined()
    expect(arg.include.statusHistory).toBeDefined()
    expect(arg.include.vendorPenalties).toBeDefined()
  })

  it('pays a completed booking the unrefunded share less the fee', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    mocks.bookingFindMany.mockResolvedValue([booking({ status: 'COMPLETED', completedAt: past })])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
    expect(result[0].onlinePaidPesewas).toBe(10000)
    expect(result[0].refundedPesewas).toBe(0)
    expect(result[0].platformFeePesewas).toBe(1000)
    expect(result[0].payoutPesewas).toBe(9000)
  })

  it('pays a late customer cancel the kept share less the fee', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({
      status: 'CANCELLED',
      cancelledAt: lateCancelAt,
      statusHistory: [{ status: 'CANCELLED', actorType: 'CUSTOMER', createdAt: lateCancelAt }],
      startAt,
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
    expect(result[0].onlinePaidPesewas).toBe(10000)
    expect(result[0].platformFeePesewas).toBe(500)
    expect(result[0].payoutPesewas).toBe(4500)
  })

  it('pays a customer no-show the full deposit less the fee', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({ status: 'NO_SHOW', noShowAt: past, vendorPenalties: [] })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
    expect(result[0].onlinePaidPesewas).toBe(10000)
    expect(result[0].platformFeePesewas).toBe(1000)
    expect(result[0].payoutPesewas).toBe(9000)
  })

  it('covers a partly refunded REFUNDED booking', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({
      status: 'REFUNDED',
      refundedAt: past,
      payments: [paidPayment({ refundedAmount: new Prisma.Decimal('30.00') })],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
    expect(result[0].onlinePaidPesewas).toBe(10000)
    expect(result[0].refundedPesewas).toBe(3000)
    // heldBack = max(amountDue=0, amountRefunded=3000) = 3000; kept = 10000-3000 = 7000
    expect(result[0].platformFeePesewas).toBe(700)
    expect(result[0].payoutPesewas).toBe(6300)
  })

  it('kept share uses the actually refunded amount when it exceeds the policy refund due', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({
      status: 'CANCELLED',
      cancelledAt: lateCancelAt,
      statusHistory: [{ status: 'CANCELLED', actorType: 'CUSTOMER', createdAt: lateCancelAt }],
      startAt,
      payments: [paidPayment({ refundedAmount: new Prisma.Decimal('80.00') })],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
    expect(result[0].refundedPesewas).toBe(8000)
    // heldBack = max(policy=5000, refunded=8000) = 8000; kept = 10000-8000 = 2000
    expect(result[0].platformFeePesewas).toBe(200)
    expect(result[0].payoutPesewas).toBe(1800)
  })

  it('excludes a vendor-initiated cancellation', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({
      status: 'CANCELLED',
      cancelledAt: past,
      statusHistory: [{ status: 'CANCELLED', actorType: 'VENDOR', createdAt: past }],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(0)
  })

  it('timed-out booking (vendor cancel) pays the vendor 0', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    // A booking the vendor-response-timeout cron cancelled: vendor never
    // responded, so the status history records a VENDOR cancellation and the
    // refund claim intent records the amount due. The vendor must be paid 0.
    const b = booking({
      status: 'CANCELLED',
      cancelledAt: past,
      statusHistory: [{ status: 'CANCELLED', actorType: 'VENDOR', createdAt: past }],
      refundClaims: [{ intent: { outcome: 'VENDOR_TIMEOUT', amountDueGhs: 100, reason: 'Vendor did not respond within 24 hours', claimToken: 'tok', claimedAt: '2020-01-01T00:00:00Z' }, progress: null }],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(0)
  })

  it('excludes a provider no-show', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({
      status: 'NO_SHOW',
      noShowAt: past,
      vendorPenalties: [{ type: 'PROVIDER_NO_SHOW' }],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(0)
  })

  it('excludes anything already in a payout', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    vendorPayoutSeed = [{ bookingIds: ['booking_1'] }]
    const b = booking({
      status: 'CANCELLED',
      cancelledAt: past,
      statusHistory: [{ status: 'CANCELLED', actorType: 'CUSTOMER', createdAt: past }],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(0)
  })

  it('CANCELLED payout does not exclude booking from eligibility', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    vendorPayoutSeed = [{ bookingIds: ['booking_1'], status: 'CANCELLED' }]
    const b = booking({
      status: 'CANCELLED',
      cancelledAt: past,
      statusHistory: [{ status: 'CANCELLED', actorType: 'CUSTOMER', createdAt: past }],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
  })

  it('FAILED payout does not exclude booking from eligibility', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    vendorPayoutSeed = [{ bookingIds: ['booking_1'], status: 'FAILED' }]
    const b = booking({
      status: 'CANCELLED',
      cancelledAt: past,
      statusHistory: [{ status: 'CANCELLED', actorType: 'CUSTOMER', createdAt: past }],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
  })

  it('excludes a booking still inside the dispute window', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({
      status: 'CANCELLED',
      cancelledAt: withinWindow,
      statusHistory: [{ status: 'CANCELLED', actorType: 'CUSTOMER', createdAt: withinWindow }],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(0)
  })

  it('excludes offline payments from the online paid total', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({
      status: 'COMPLETED',
      completedAt: past,
      payments: [
        paidPayment({ amount: new Prisma.Decimal('100.00'), paystackRef: 'PS-1' }),
        paidPayment({ id: 'payment_2', amount: new Prisma.Decimal('50.00'), paystackRef: null }),
      ],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
    expect(result[0].onlinePaidPesewas).toBe(10000)
    expect(result[0].payoutPesewas).toBe(9000)
  })

  it('holds back the larger of amount due and amount refunded', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    // Intent was to refund 50 GHS (amountDueGhs); only 30 confirmed.
    // heldBack = max(amountDue=5000, amountRefunded=3000) = 5000
    const b = booking({
      status: 'REFUNDED',
      refundedAt: past,
      payments: [paidPayment({ refundedAmount: new Prisma.Decimal('30.00') })],
      refundClaims: [{ intent: { outcome: 'REFUND', amountDueGhs: 50, reason: 'Customer satisfaction', claimToken: 'tok', claimedAt: '2020-01-01T00:00:00Z' }, progress: null }],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
    expect(result[0].onlinePaidPesewas).toBe(10000)
    expect(result[0].refundedPesewas).toBe(3000)
    // heldBack = max(5000, 3000) = 5000; kept = 10000-5000 = 5000
    expect(result[0].platformFeePesewas).toBe(500)
    expect(result[0].payoutPesewas).toBe(4500)
  })

  it('excludes a REFUNDED booking whose refund was never confirmed and has no claim intent', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({
      status: 'REFUNDED',
      refundedAt: past,
      payments: [paidPayment({ refundedAmount: new Prisma.Decimal('0.00') })],
      refundClaims: [],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(0)
  })

  it('uses the intent amountDueGhs when it exceeds confirmed refunds on a CANCELLED booking', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')
    const b = booking({
      status: 'CANCELLED',
      cancelledAt: lateCancelAt,
      statusHistory: [{ status: 'CANCELLED', actorType: 'CUSTOMER', createdAt: lateCancelAt }],
      startAt,
      payments: [paidPayment({ refundedAmount: new Prisma.Decimal('10.00') })],
      refundClaims: [{ intent: { outcome: 'REFUND', amountDueGhs: 50, reason: 'Customer satisfaction', claimToken: 'tok', claimedAt: '2020-01-01T00:00:00Z' }, progress: null }],
    })
    mocks.bookingFindMany.mockResolvedValue([b])

    const result = await getPayoutEligibleBookings(vendorId)
    expect(result).toHaveLength(1)
    // heldBack = max(amountDue=5000, amountRefunded=1000) = 5000; kept = 10000-5000 = 5000
    expect(result[0].refundedPesewas).toBe(1000)
    expect(result[0].platformFeePesewas).toBe(500)
    expect(result[0].payoutPesewas).toBe(4500)
  })
})
