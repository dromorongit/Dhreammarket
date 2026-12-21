import { describe, it, expect, vi, beforeEach } from 'vitest'
import { getPrisma } from '@/lib/prisma'

const bookingFindMany = vi.fn()
const vendorReliabilityUpsert = vi.fn()
const storeFindMany = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    booking: { findMany: bookingFindMany },
    vendorReliability: { upsert: vendorReliabilityUpsert },
    store: { findMany: storeFindMany },
  }),
}))

const getPolicyFieldsMock = vi.hoisted(() => vi.fn(() => ({
  depositPct: 20,
  cancelWindowHours: 24,
  cancelRefundPct: 100,
  lateCancelWindowHours: 2,
  lateCancelRefundPct: 50,
  noShowRefundPct: 0,
  providerNoShowRefundPct: 100,
  lateArrivalMins: 15,
  rescheduleWindowHours: 24,
})))

vi.mock('./policy', () => ({
  getPolicyFields: getPolicyFieldsMock,
}))

import { computeStoreReliability, saveStoreReliability } from './reliability'

const now = new Date('2026-06-15T12:00:00Z')
const daysAgo = (d: number) => new Date(now.getTime() - d * 86400000)
const daysFromNow = (d: number) => new Date(now.getTime() + d * 86400000)
const windowStart = new Date(now.getTime() - 90 * 86400000)

let allBookings: any[] = []

bookingFindMany.mockImplementation(async ({ where }: any = {}) => {
  let list = allBookings
  if (where?.createdAt) {
    const gte = where.createdAt.gte ? new Date(where.createdAt.gte) : null
    const lte = where.createdAt.lte ? new Date(where.createdAt.lte) : null
    list = list.filter((b) => {
      const t = new Date(b.createdAt).getTime()
      if (gte && t < gte.getTime()) return false
      if (lte && t > lte.getTime()) return false
      return true
    })
  }
  return list
})

function buildBooking(overrides: Record<string, unknown> = {}) {
  const createdAt = (overrides.createdAt as Date) ?? daysAgo(10)
  const startAt = (overrides.startAt as Date) ?? daysAgo(5)
  const status = (overrides.status as string) ?? 'COMPLETED'
  return {
    id: (overrides.id as string) ?? 'booking-1',
    storeId: 'store-1',
    customerId: (overrides.customerId as string | null) ?? 'cust-1',
    guestPhone: (overrides.guestPhone as string | null) ?? null,
    vendorId: 'vendor-1',
    status,
    createdAt,
    startAt,
    completedAt:
      overrides.completedAt ?? (status === 'COMPLETED' ? daysAgo(4) : null),
    confirmedAt: (overrides.confirmedAt as Date | null) ?? null,
    cancelledAt: (overrides.cancelledAt as Date | null) ?? null,
    refundedAt: (overrides.refundedAt as Date | null) ?? null,
    checkedInAt: (overrides.checkedInAt as Date | null) ?? null,
    dispute: (overrides.dispute as { id: string; status: string } | null) ?? null,
    statusHistory: [
      {
        id: 'h-1',
        bookingId: (overrides.id as string) ?? 'booking-1',
        status,
        actorType: (overrides.cancelActor as string) ?? 'VENDOR',
        createdAt,
      },
    ],
    customer: overrides.customerId
      ? { id: overrides.customerId as string, phone: '0800000001' }
      : null,
    policySnapshot: {},
    service: { id: 'service-1', bookingMode: (overrides.bookingMode as string) ?? 'INSTANT' },
    ...overrides,
  } as any
}

function filler(count: number, from = 0) {
  const out: any[] = []
  for (let i = 0; i < count; i++) {
    out.push(
      buildBooking({
        id: `filler-${from + i}`,
        customerId: `filler-cust-${from + i}`,
        status: 'COMPLETED',
        startAt: daysAgo(1),
        checkedInAt: null,
        dispute: null,
      })
    )
  }
  return out
}

beforeEach(() => {
  vi.clearAllMocks()
  allBookings = []
  vendorReliabilityUpsert.mockResolvedValue({})
  storeFindMany.mockResolvedValue([])
  getPolicyFieldsMock.mockReturnValue({
    depositPct: 20,
    cancelWindowHours: 24,
    cancelRefundPct: 100,
    lateCancelWindowHours: 2,
    lateCancelRefundPct: 50,
    noShowRefundPct: 0,
    providerNoShowRefundPct: 100,
    lateArrivalMins: 15,
    rescheduleWindowHours: 24,
  })
})

describe('computeStoreReliability', () => {
  it('no bookings: sampleSize 0, newProvider true, all rates null', async () => {
    const result = await computeStoreReliability('store-1', now)
    expect(result.sampleSize).toBe(0)
    expect(result.newProvider).toBe(true)
    expect(result.acceptanceRate).toBeNull()
    expect(result.onTimeRate).toBeNull()
    expect(result.completionRate).toBeNull()
    expect(result.noShowRate).toBeNull()
    expect(result.cancellationRate).toBeNull()
    expect(result.medianResponseMins).toBeNull()
    expect(result.repeatClientRate).toBeNull()
  })

  it('fewer than 5 bookings: newProvider true, rates null, sampleSize returned', async () => {
    allBookings = [1, 2, 3, 4].map((i) => buildBooking({ id: `b-${i}`, status: 'COMPLETED' }))
    const result = await computeStoreReliability('store-1', now)
    expect(result.sampleSize).toBe(4)
    expect(result.newProvider).toBe(true)
    expect(result.acceptanceRate).toBeNull()
    expect(result.completionRate).toBeNull()
    expect(result.onTimeRate).toBeNull()
  })

  it('acceptance rate REQUEST mode only: accepted / (accepted + declined + timed out)', async () => {
    const base = daysAgo(20)
    allBookings = [
      buildBooking({ id: 'b-1', bookingMode: 'REQUEST', status: 'CONFIRMED', confirmedAt: new Date(base.getTime() + 30 * 60000), createdAt: base }),
      buildBooking({ id: 'b-2', bookingMode: 'REQUEST', status: 'CONFIRMED', confirmedAt: new Date(base.getTime() + 30 * 60000), createdAt: base }),
      buildBooking({ id: 'b-3', bookingMode: 'REQUEST', status: 'REFUNDED', cancelledAt: new Date(base.getTime() + 30 * 60000), createdAt: base }),
      buildBooking({ id: 'b-4', bookingMode: 'REQUEST', status: 'PENDING', startAt: daysFromNow(2), createdAt: base }), // not timed out (future)
      buildBooking({ id: 'b-5', bookingMode: 'INSTANT', status: 'CONFIRMED', confirmedAt: new Date(base.getTime() + 30 * 60000), createdAt: base }),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.accepted).toBe(2)
    expect(result.counts.declined).toBe(1)
    expect(result.counts.timedOut).toBe(0)
    expect(result.acceptanceRate).toBe(66.7) // 2 / 3
  })

  it('acceptance rate null when no REQUEST resolutions', async () => {
    allBookings = [
      buildBooking({ id: 'b-1', bookingMode: 'REQUEST', status: 'PENDING', startAt: daysFromNow(2), createdAt: daysAgo(30) }),
      buildBooking({ id: 'b-2', bookingMode: 'INSTANT', status: 'CONFIRMED' }),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.acceptanceRate).toBeNull()
  })

  it('timed out counts a REQUEST booking whose startAt passed while still PENDING', async () => {
    const base = daysAgo(40)
    allBookings = [
      buildBooking({ id: 'b-1', bookingMode: 'REQUEST', status: 'PENDING', startAt: daysAgo(10), createdAt: base }),
      ...filler(4),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.timedOut).toBe(1)
    expect(result.newProvider).toBe(false)
  })

  it('on-time rate: checkedInAt within lateArrivalMins counts as on-time', async () => {
    const start = daysAgo(1)
    allBookings = [
      buildBooking({ id: 'b-1', status: 'COMPLETED', startAt: start, checkedInAt: new Date(start.getTime() + 10 * 60000) }),
      buildBooking({ id: 'b-2', status: 'COMPLETED', startAt: start, checkedInAt: new Date(start.getTime() + 20 * 60000) }),
      ...filler(3),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.checkedIn).toBe(2)
    expect(result.counts.onTime).toBe(1)
    expect(result.onTimeRate).toBe(50)
  })

  it('on-time boundary exactly at threshold counts as on-time', async () => {
    const start = daysAgo(1)
    allBookings = [
      buildBooking({ id: 'b-1', status: 'COMPLETED', startAt: start, checkedInAt: new Date(start.getTime() + 15 * 60000) }),
      ...filler(4),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.onTimeRate).toBe(100)
  })

  it('bookings without check-in do not enter on-time denominator', async () => {
    const start = daysAgo(1)
    allBookings = [
      buildBooking({ id: 'b-1', status: 'COMPLETED', startAt: start, checkedInAt: null }),
      ...filler(4),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.checkedIn).toBe(0)
    expect(result.onTimeRate).toBeNull()
  })

  it('completion rate excludes customer cancellations and vendor-favor disputes', async () => {
    const start = daysAgo(1)
    allBookings = [
      buildBooking({ id: 'b-1', status: 'COMPLETED', startAt: start }),
      buildBooking({ id: 'b-2', status: 'COMPLETED', startAt: start }),
      buildBooking({ id: 'b-3', status: 'COMPLETED', startAt: start }),
      buildBooking({ id: 'b-4', status: 'COMPLETED', startAt: start }),
      buildBooking({ id: 'b-5', status: 'CANCELLED', startAt: start, cancelActor: 'CUSTOMER' }),
      buildBooking({ id: 'b-6', status: 'CANCELLED', startAt: start, cancelActor: 'VENDOR', dispute: { id: 'd-1', status: 'RESOLVED_VENDOR' } }),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.reachedStart).toBe(6)
    expect(result.counts.customerCancellations).toBe(1)
    expect(result.counts.disputeResolvedVendor).toBe(1)
    expect(result.counts.completed).toBe(4)
    expect(result.completionRate).toBe(100) // 4 / (6 - 1 - 1)
  })

  it('customer-caused cancellation is tracked and excluded from completion denominator', async () => {
    const start = daysAgo(1)
    allBookings = [
      buildBooking({ id: 'b-1', status: 'COMPLETED', startAt: start }),
      buildBooking({ id: 'b-2', status: 'CANCELLED', startAt: start, cancelActor: 'CUSTOMER' }),
      ...filler(3),
    ]
    const result = await computeStoreReliability('store-1', now)
    // reachedStart=5, customerCancellations=1, disputeVendor=0 => denom=4, completed=4 => 100
    expect(result.completionRate).toBe(100)
  })

  it('no-show rate among bookings that reached start time', async () => {
    const start = daysAgo(1)
    allBookings = [
      buildBooking({ id: 'b-1', status: 'COMPLETED', startAt: start }),
      buildBooking({ id: 'b-2', status: 'NO_SHOW', startAt: start }),
      buildBooking({ id: 'b-3', status: 'NO_SHOW', startAt: start }),
      ...filler(2),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.reachedStart).toBe(5)
    expect(result.counts.providerNoShow).toBe(2)
    expect(result.noShowRate).toBeCloseTo(40, 1) // 2 / 5
  })

  it('cancellation rate = vendor-initiated cancellations / all bookings', async () => {
    allBookings = [
      buildBooking({ id: 'b-1', status: 'CANCELLED', cancelActor: 'VENDOR' }),
      buildBooking({ id: 'b-2', status: 'CANCELLED', cancelActor: 'CUSTOMER' }),
      ...filler(6),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.vendorCancellations).toBe(1)
    expect(result.counts.customerCancellations).toBe(1)
    expect(result.cancellationRate).toBe(12.5) // 1 / 8
  })

  it('median response time REQUEST mode: creation to accept/decline', async () => {
    const created = daysAgo(20)
    allBookings = [
      buildBooking({ id: 'b-1', bookingMode: 'REQUEST', status: 'CONFIRMED', confirmedAt: new Date(created.getTime() + 30 * 60000), createdAt: created }),
      buildBooking({ id: 'b-2', bookingMode: 'REQUEST', status: 'CONFIRMED', confirmedAt: new Date(created.getTime() + 90 * 60000), createdAt: created }),
      buildBooking({ id: 'b-3', bookingMode: 'REQUEST', status: 'REFUNDED', cancelledAt: new Date(created.getTime() + 10 * 60000), createdAt: created }),
      buildBooking({ id: 'b-4', bookingMode: 'REQUEST', status: 'PENDING', startAt: daysFromNow(2), createdAt: created }),
      buildBooking({ id: 'b-5', bookingMode: 'INSTANT', status: 'CONFIRMED', confirmedAt: new Date(created.getTime() + 5 * 60000), createdAt: created }),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.responseSamples).toBe(3)
    expect(result.medianResponseMins).toBe(30)
  })

  it('repeat clients: registered customers and guests matched by phone', async () => {
    allBookings = [
      buildBooking({ id: 'b-1', customerId: 'c-a', status: 'COMPLETED' }),
      buildBooking({ id: 'b-2', customerId: 'c-a', status: 'COMPLETED' }),
      buildBooking({ id: 'b-3', customerId: 'c-b', status: 'COMPLETED' }),
      buildBooking({ id: 'b-4', guestPhone: '0800000002', status: 'COMPLETED' }),
      buildBooking({ id: 'b-5', guestPhone: '0800000002', status: 'COMPLETED' }),
      ...filler(1),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.customers).toBe(4)
    expect(result.counts.repeatCustomers).toBe(2)
    expect(result.repeatClientRate).toBe(50)
  })

  it('bookings outside the 90-day window are excluded', async () => {
    allBookings = [
      buildBooking({ id: 'b-old', createdAt: daysAgo(100), status: 'COMPLETED' }),
      buildBooking({ id: 'b-recent', createdAt: daysAgo(10), status: 'COMPLETED' }),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.sampleSize).toBe(1)
    expect(result.counts.totalBookings).toBe(1)
  })

  it('dispute statuses other than RESOLVED_VENDOR do not shield the vendor', async () => {
    const start = daysAgo(1)
    allBookings = [
      buildBooking({ id: 'b-1', status: 'COMPLETED', startAt: start, dispute: { id: 'd-1', status: 'OPEN' } }),
      buildBooking({ id: 'b-2', status: 'COMPLETED', startAt: start, dispute: { id: 'd-2', status: 'RESOLVED_CUSTOMER' } }),
      ...filler(3),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.counts.disputeResolvedVendor).toBe(0)
    expect(result.counts.completed).toBe(5)
    expect(result.completionRate).toBe(100)
  })

  it('below 5 bookings returns sampleSize and New provider instead of rates', async () => {
    allBookings = [
      buildBooking({ id: 'b-1', status: 'COMPLETED', startAt: daysAgo(1), checkedInAt: daysAgo(1) }),
      buildBooking({ id: 'b-2', status: 'COMPLETED', startAt: daysAgo(1), checkedInAt: daysAgo(1) }),
    ]
    const result = await computeStoreReliability('store-1', now)
    expect(result.sampleSize).toBe(2)
    expect(result.newProvider).toBe(true)
    expect(result.acceptanceRate).toBeNull()
    expect(result.completionRate).toBeNull()
    expect(result.onTimeRate).toBeNull()
  })
})

describe('saveStoreReliability', () => {
  it('new provider persists zero rates with sampleSize', async () => {
    await saveStoreReliability('store-1', {
      storeId: 'store-1',
      sampleSize: 2,
      newProvider: true,
      acceptanceRate: null,
      onTimeRate: null,
      completionRate: null,
      noShowRate: null,
      cancellationRate: null,
      medianResponseMins: null,
      repeatClientRate: null,
      counts: {} as any,
      updatedAt: now,
    })
    expect(vendorReliabilityUpsert).toHaveBeenCalledWith({
      where: { storeId: 'store-1' },
      create: expect.objectContaining({
        storeId: 'store-1',
        sampleSize: 2,
        acceptanceRate: 0,
        onTimeRate: 0,
        completionRate: 0,
        noShowRate: 0,
        cancellationRate: 0,
        medianResponseMins: 0,
        repeatClientRate: 0,
      }),
      update: expect.objectContaining({ sampleSize: 2 }),
    })
  })
})
