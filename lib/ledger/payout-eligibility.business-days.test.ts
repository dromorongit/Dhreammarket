import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Prisma } from '@prisma/client'
import { computeStoreBalance } from './payout-eligibility'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
const mockGetPrisma = vi.mocked(getPrisma)

function D(v: any) { return new Prisma.Decimal(String(v)) }

const CUTOVER = new Date('2026-09-01T00:00:00.000Z')
const FRIDAY = new Date('2026-10-23T17:00:00.000Z')
const TUESDAY = new Date('2026-10-27T17:00:00.000Z')

// effectiveConfirmation = deliveredAt + autoConfirmDays (default 3).
// Delivered Friday Oct 23 17:00 -> auto-confirmed Monday Oct 26 17:00.
const DELIVERED_FRIDAY = FRIDAY
const AUTO_CONFIRMED_MONDAY = new Date('2026-10-26T17:00:00.000Z')

function buildClient(seed: { items?: any[]; policy?: any; openReturns?: string[] } = {}) {
  const items = seed.items ?? []
  const openReturns = seed.openReturns ?? []
  const mockPrisma = {
    platformPolicy: {
      findUnique: vi.fn(async () => seed.policy ?? { systemCutoverTimestamp: CUTOVER, holidayList: [] }),
    },
  }
  mockGetPrisma.mockReturnValue(mockPrisma as any)

  const client: any = {
    orderItem: {
      findMany: vi.fn(async (args: any) => {
        const where = args?.where ?? {}
        return items.filter((it: any) => {
          if (where.product?.storeId !== undefined && it.storeId !== where.product.storeId) return false
          if (where.order?.paymentStatus !== undefined && it.paymentStatus !== where.order.paymentStatus) return false
          if (where.order?.status?.in !== undefined && !where.order.status.in.includes(it.orderStatus)) return false
          if (where.order?.source !== undefined && it.source !== where.order.source) return false
          if (where.deliveredAt?.not === null && it.deliveredAt === null) return false
          return true
        }).map((it: any) => ({
          id: it.id,
          vendorEarnings: it.vendorEarnings,
          deliveredAt: it.deliveredAt,
          deliveryConfirmedAt: it.deliveryConfirmedAt,
          order: it.order ? { createdAt: it.order.createdAt, completedAt: it.order.completedAt } : undefined,
        }))
      }),
    },
    vendorBalanceAdjustment: { findMany: vi.fn(async () => []) },
    vendorPayout: { findMany: vi.fn(async () => []) },
    store: { findUnique: vi.fn(async () => ({ userId: 'vendor-1' })) },
    returnRequest: {
      findMany: vi.fn(async ({ where }: any) => {
        const ids = where.orderItemId?.in ?? []
        const statuses = where.status?.in ?? []
        return openReturns
          .filter((id: string) => ids.includes(id))
          .map((id: string) => ({ orderItemId: id, status: statuses[0] ?? 'PENDING' }))
      }),
    },
  }
  return { client, mockPrisma }
}

const baseItem = (overrides: any = {}) => ({
  id: 'i1',
  storeId: 's1',
  vendorEarnings: 100,
  deliveredAt: DELIVERED_FRIDAY,
  deliveryConfirmedAt: null,
  paymentStatus: 'PAID',
  orderStatus: 'DELIVERED',
  source: 'ONLINE',
  ...overrides,
})

describe('computeStoreBalance business-day payouts (flag on)', () => {
  beforeEach(() => {
    process.env.BUSINESS_DAY_PAYOUT_ENABLED = 'true'
    vi.clearAllMocks()
  })

  afterEach(() => {
    delete process.env.BUSINESS_DAY_PAYOUT_ENABLED
    delete process.env.PAYOUT_HOLD_DAYS
  })

  it('delivered Friday auto-confirms Monday; eligible one business day later (Tuesday), not before', async () => {
    const item = baseItem({
      order: { createdAt: new Date('2026-09-10T00:00:00.000Z'), completedAt: TUESDAY },
    })
    const client = buildClient({ items: [item] }).client

    const eligible = await computeStoreBalance(client, { storeId: 's1', now: TUESDAY, holdDays: 1 })
    expect(eligible.itemCount).toBe(1)
    expect(eligible.credits.toString()).toBe('100')

    const notYet = await computeStoreBalance(client, { storeId: 's1', now: new Date(TUESDAY.getTime() - 1) })
    expect(notYet.itemCount).toBe(0)
    expect(notYet.credits.toString()).toBe('0')
  })

  it('holiday on the counted business day pushes eligibility to the next business day', async () => {
    const item = baseItem({
      order: { createdAt: new Date('2026-09-10T00:00:00.000Z'), completedAt: TUESDAY },
    })
    const client = buildClient({
      items: [item],
      policy: { systemCutoverTimestamp: CUTOVER, holidayList: ['2026-10-27'] },
    }).client
    const wednesday = new Date('2026-10-28T17:00:00.000Z')
    const b = await computeStoreBalance(client, { storeId: 's1', now: wednesday, holdDays: 1 })
    expect(b.itemCount).toBe(1)
    expect(b.credits.toString()).toBe('100')

    const tuesday = new Date('2026-10-27T17:00:00.000Z')
    const notYet = await computeStoreBalance(client, { storeId: 's1', now: tuesday, holdDays: 1 })
    expect(notYet.itemCount).toBe(0)
  })

  it('completedAt null still eligible: hold is driven by per-item confirmation, not order completedAt', async () => {
    const item = baseItem({
      order: { createdAt: new Date('2026-09-10T00:00:00.000Z'), completedAt: null },
    })
    const client = buildClient({ items: [item] }).client
    const b = await computeStoreBalance(client, { storeId: 's1', now: TUESDAY, holdDays: 1 })
    expect(b.itemCount).toBe(1)
    expect(b.credits.toString()).toBe('100')
  })

  it('open return request blocks release (buyer reported not received)', async () => {
    const item = baseItem({
      order: { createdAt: new Date('2026-09-10T00:00:00.000Z'), completedAt: TUESDAY },
    })
    const client = buildClient({ items: [item], openReturns: ['i1'] }).client
    const b = await computeStoreBalance(client, { storeId: 's1', now: TUESDAY, holdDays: 1 })
    expect(b.itemCount).toBe(0)
    expect(b.credits.toString()).toBe('0')
  })

  it('pre-cutover order uses calendar hold from confirmation', async () => {
    const item = baseItem({
      deliveredAt: new Date('2026-10-20T10:00:00.000Z'),
      deliveryConfirmedAt: null,
      order: { createdAt: new Date('2026-08-01T00:00:00.000Z'), completedAt: TUESDAY },
    })
    const client = buildClient({ items: [item] }).client
    // confirmAt = Oct 20 + 3d = Oct 23; + 7d hold = Oct 30. Eligible Oct 30.
    const eligible = await computeStoreBalance(client, { storeId: 's1', now: new Date('2026-10-30T10:00:00.000Z') })
    expect(eligible.itemCount).toBe(1)
    expect(eligible.credits.toString()).toBe('100')

    const notYet = await computeStoreBalance(client, { storeId: 's1', now: new Date('2026-10-29T10:00:00.000Z') })
    expect(notYet.itemCount).toBe(0)
  })

  it('uses policy autoConfirmDeliveryDays for the confirmation date', async () => {
    const item = baseItem({
      order: { createdAt: new Date('2026-09-10T00:00:00.000Z'), completedAt: TUESDAY },
    })
    const client = buildClient({
      items: [item],
      policy: { systemCutoverTimestamp: CUTOVER, holidayList: [], autoConfirmDeliveryDays: 5 },
    }).client
    // confirmAt = Oct 23 + 5d = Oct 28; + 1d hold = Oct 29. Eligible Oct 29.
    const eligible = await computeStoreBalance(client, { storeId: 's1', now: new Date('2026-10-29T17:00:00.000Z'), holdDays: 1 })
    expect(eligible.itemCount).toBe(1)
    expect(eligible.credits.toString()).toBe('100')

    const notYet = await computeStoreBalance(client, { storeId: 's1', now: new Date('2026-10-28T17:00:00.000Z'), holdDays: 1 })
    expect(notYet.itemCount).toBe(0)
  })
})

describe('computeStoreBalance multi-seller isolation (flag on)', () => {
  beforeEach(() => {
    process.env.BUSINESS_DAY_PAYOUT_ENABLED = 'true'
    vi.clearAllMocks()
  })

  afterEach(() => {
    delete process.env.BUSINESS_DAY_PAYOUT_ENABLED
    delete process.env.PAYOUT_HOLD_DAYS
  })

  it("one seller's delivery never makes the other seller's items payable", async () => {
    const orderCreated = new Date('2026-09-10T00:00:00.000Z')
    const orderCompleted = TUESDAY // order-level completion; must not leak to sibling items
    const items = [
      // seller A: delivered, auto-confirmed Monday, +1 business day = Tuesday => eligible
      { id: 'iA', storeId: 'sA', vendorEarnings: 100, deliveredAt: DELIVERED_FRIDAY, deliveryConfirmedAt: null, paymentStatus: 'PAID', orderStatus: 'DELIVERED', source: 'ONLINE', order: { createdAt: orderCreated, completedAt: orderCompleted } },
      // seller B: not delivered by seller B (deliveredAt null) => must NOT be payable even though the order completed
      { id: 'iB', storeId: 'sB', vendorEarnings: 50, deliveredAt: null, deliveryConfirmedAt: null, paymentStatus: 'PAID', orderStatus: 'DELIVERED', source: 'ONLINE', order: { createdAt: orderCreated, completedAt: orderCompleted } },
    ]
    const client = buildClient({ items }).client

    const a = await computeStoreBalance(client, { storeId: 'sA', now: TUESDAY, holdDays: 1 })
    expect(a.itemCount).toBe(1)
    expect(a.credits.toString()).toBe('100')

    const b = await computeStoreBalance(client, { storeId: 'sB', now: TUESDAY, holdDays: 1 })
    expect(b.itemCount).toBe(0)
    expect(b.credits.toString()).toBe('0')
  })

  it('sibling seller delivering later does not retroactively pay the first seller early', async () => {
    const orderCreated = new Date('2026-09-10T00:00:00.000Z')
    const items = [
      { id: 'iA', storeId: 'sA', vendorEarnings: 100, deliveredAt: DELIVERED_FRIDAY, deliveryConfirmedAt: null, paymentStatus: 'PAID', orderStatus: 'DELIVERED', source: 'ONLINE', order: { createdAt: orderCreated, completedAt: TUESDAY } },
      { id: 'iB', storeId: 'sB', vendorEarnings: 50, deliveredAt: new Date('2026-10-26T10:00:00.000Z'), deliveryConfirmedAt: null, paymentStatus: 'PAID', orderStatus: 'DELIVERED', source: 'ONLINE', order: { createdAt: orderCreated, completedAt: TUESDAY } },
    ]
    const client = buildClient({ items }).client
    // Monday Oct 26: seller A eligible (confirmAt Mon + 1 business day = Tue? no: now is Mon).
    // confirmAt A = Mon Oct 26; +1 business day = Tue Oct 27. Now Mon Oct 26 => not yet.
    const monday = new Date('2026-10-26T17:00:00.000Z')
    const a = await computeStoreBalance(client, { storeId: 'sA', now: monday, holdDays: 1 })
    expect(a.itemCount).toBe(0)
    // seller B: delivered Mon Oct 26, confirmAt Thu Oct 29 (+3d); +1 = Fri Oct 30. Not eligible Mon.
    const b = await computeStoreBalance(client, { storeId: 'sB', now: monday, holdDays: 1 })
    expect(b.itemCount).toBe(0)
  })
})

describe('computeStoreBalance flag off behaves as before (calendar hold from confirmation)', () => {
  beforeEach(() => {
    delete process.env.BUSINESS_DAY_PAYOUT_ENABLED
    delete process.env.PAYOUT_HOLD_DAYS
    vi.clearAllMocks()
  })

  it('eligibility starts at effective confirmation (deliveredAt + auto-confirm days), then hold', async () => {
    const item = baseItem({
      deliveredAt: new Date('2026-10-20T10:00:00.000Z'),
      order: { createdAt: new Date('2026-09-10T00:00:00.000Z'), completedAt: TUESDAY },
    })
    const client = buildClient({ items: [item] }).client
    // confirmAt = Oct 20 + 3d = Oct 23; holdDays 7 => eligible Oct 30.
    const b = await computeStoreBalance(client, { storeId: 's1', now: new Date('2026-10-30T10:00:00.000Z'), holdDays: 7 })
    expect(b.itemCount).toBe(1)
    expect(b.credits.toString()).toBe('100')

    const notYet = await computeStoreBalance(client, { storeId: 's1', now: new Date('2026-10-29T10:00:00.000Z'), holdDays: 7 })
    expect(notYet.itemCount).toBe(0)
  })

  it('buyer explicit deliveryConfirmedAt starts the hold immediately', async () => {
    const confirmedAt = new Date('2026-10-20T10:00:00.000Z')
    const item = baseItem({
      deliveredAt: new Date('2026-10-15T10:00:00.000Z'),
      deliveryConfirmedAt: confirmedAt,
      order: { createdAt: new Date('2026-09-10T00:00:00.000Z'), completedAt: TUESDAY },
    })
    const client = buildClient({ items: [item] }).client
    // confirmAt = deliveryConfirmedAt = Oct 20; holdDays 0 => eligible Oct 20.
    const b = await computeStoreBalance(client, { storeId: 's1', now: new Date('2026-10-20T10:00:00.000Z'), holdDays: 0 })
    expect(b.itemCount).toBe(1)
    expect(b.credits.toString()).toBe('100')
  })

  it('not delivered yet (no deliveredAt, no confirmation) is not eligible', async () => {
    const item = baseItem({
      deliveredAt: null,
      order: { createdAt: new Date('2026-09-10T00:00:00.000Z'), completedAt: TUESDAY },
    })
    const client = buildClient({ items: [item] }).client
    const b = await computeStoreBalance(client, { storeId: 's1', now: TUESDAY, holdDays: 0 })
    expect(b.itemCount).toBe(0)
    expect(b.credits.toString()).toBe('0')
  })
})
