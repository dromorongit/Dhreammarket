import { Prisma, type PlatformPolicy, type ReturnStatus } from '@prisma/client'
import type { LedgerClient } from './corrective-ledger'
import { getPayoutHoldDays } from './payout-config'
import { getLegacyEligibleEarnings } from './legacy-eligibility'
import { isBusinessDayPayoutEnabled } from '../feature-flags'
import { addBusinessDays } from './business-days'
import { effectiveConfirmation, getPolicy } from '../delivery'

export type StoreBalance = {
  credits: Prisma.Decimal
  debits: Prisma.Decimal
  paid: Prisma.Decimal
  available: Prisma.Decimal
  net: Prisma.Decimal
  itemCount: number
  holdDays: number
  asOf: Date
  eligibleItemIds: string[]
}

export type AvailableResult = {
  available: Prisma.Decimal
  net: Prisma.Decimal
}

export function computeAvailable(
  credits: Prisma.Decimal,
  debits: Prisma.Decimal,
  paid: Prisma.Decimal
): AvailableResult {
  const net = credits.minus(debits).minus(paid)
  const available = net.isNegative() ? new Prisma.Decimal(0) : net
  return { available, net }
}

function toDecimal(value: unknown): Prisma.Decimal {
  if (value === null || value === undefined) return new Prisma.Decimal(0)
  if (value instanceof Prisma.Decimal) return value
  return new Prisma.Decimal(String(value))
}

export async function computeStoreBalance(
  client: LedgerClient,
  input: { storeId: string; now?: Date; holdDays?: number }
): Promise<StoreBalance> {
  const holdDays = input.holdDays ?? getPayoutHoldDays()
  const asOf = input.now ?? new Date()

  const isEnabled = isBusinessDayPayoutEnabled()
  let policy: PlatformPolicy | null = null
  if (isEnabled) {
    policy = await getPolicy()
  }

  const where: any = {
    product: { storeId: input.storeId },
    order: {
      paymentStatus: 'PAID',
      status: { in: ['DELIVERED', 'COMPLETED'] },
      OR: [
        { source: 'ONLINE' },
        { source: 'MANUAL', payment: { status: 'PAID' } },
      ],
    },
  }
  // When business-day payouts are active, eligibility is driven by the order's
  // completedAt rather than deliveredAt, so do not filter on deliveredAt here.
  if (!isEnabled) {
    where.deliveredAt = { not: null }
  }

  const select: any = { id: true, vendorEarnings: true, deliveredAt: true, deliveryConfirmedAt: true }
  if (isEnabled) {
    select.order = { select: { createdAt: true, completedAt: true } }
  }

  const items = (await client.orderItem.findMany({ where, select: select } as any)) as any[]

  // Open (non-terminal) ReturnRequests on these items: an open case means the
  // buyer has reported "not received" and blocks auto-confirmation, and the
  // item's funds are held until the return is resolved. Fetched before the
  // eligibility filter so effectiveConfirmation can account for the open case.
  const openReturnRows =
    items.length > 0 && typeof client?.returnRequest?.findMany === 'function'
      ? await client.returnRequest.findMany({
          where: {
            orderItemId: { in: items.map((i) => i.id) },
            status: { in: ['PENDING', 'ITEM_IN_TRANSIT', 'ITEM_RECEIVED', 'AWAITING_REFUND', 'ESCALATED'] },
          },
          select: { orderItemId: true },
        })
      : []
  const heldItemIds = new Set(openReturnRows.map((r: any) => r.orderItemId))

  const candidateItems = items.filter((item) => {
    const order = (item as any).order
    const hasOpenCase = heldItemIds.has(item.id)
    const confirmAt = effectiveConfirmation(
      { deliveredAt: item.deliveredAt, deliveryConfirmedAt: item.deliveryConfirmedAt, hasOpenCase },
      policy ?? ({} as PlatformPolicy),
      hasOpenCase
    )
    if (!confirmAt) return false
    const cutover = policy?.systemCutoverTimestamp
    const postCutover =
      isEnabled &&
      !!cutover &&
      !!order?.createdAt &&
      new Date(order.createdAt).getTime() >= new Date(cutover).getTime()
    if (postCutover) {
      return addBusinessDays(confirmAt, holdDays, policy?.holidayList ?? []).getTime() <= asOf.getTime()
    }
    return confirmAt.getTime() + holdDays * 24 * 60 * 60 * 1000 <= asOf.getTime()
  })

  const eligibleItems = candidateItems.filter((item) => !heldItemIds.has(item.id))

  const itemIds = eligibleItems.map((i) => i.id)

  const credits = eligibleItems.reduce((sum, item) => {
    const ve = item.vendorEarnings
    const rounded =
      ve === null || ve === undefined
        ? new Prisma.Decimal(0)
        : toDecimal(ve).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
    return sum.plus(rounded)
  }, new Prisma.Decimal(0))

  let debits = new Prisma.Decimal(0)
  if (itemIds.length > 0) {
    const adjustments = await client.vendorBalanceAdjustment.findMany({
      where: { orderItemId: { in: itemIds } },
    })
    const adjustmentSum = adjustments.reduce(
      (sum, adj) => sum.plus(toDecimal(adj.amount)),
      new Prisma.Decimal(0)
    )
    // Signed convention: a negative amount is a debit (increases debits),
    // a positive amount is a credit (reduces debits). debits = -(sum amount).
    debits = adjustmentSum.negated()
  }

  // Conservative scoping: reuse the legacy payout scoping (by vendorId) so paid
  // is never smaller than the legacy calculation subtracted. A store resolves
  // to its owning vendor; payouts for that vendor across ALL of its stores (and
  // any legacy payout with a null storeId) are included. This over-subtracts
  // for multi-store vendors but guarantees paid_new >= paid_old.
  const store = await client.store.findUnique({
    where: { id: input.storeId },
    select: { userId: true },
  })
  const vendorId = store?.userId
  const payoutWhere: any = { status: { in: ['PENDING', 'PROCESSING', 'PAID'] } }
  if (vendorId) {
    payoutWhere.OR = [{ storeId: input.storeId }, { vendorId }]
  } else {
    payoutWhere.storeId = input.storeId
  }

  const payouts = await client.vendorPayout.findMany({
    where: payoutWhere,
    select: { amount: true, bookingIds: true },
  })

  const paid = payouts.reduce((sum, p) => {
    // Only order payouts count against available earnings: missing or empty
    // bookingIds means order payout; booking payouts (non-empty bookingIds) are
    // excluded so they cannot reduce order-eligible earnings.
    const isBookingPayout = Array.isArray(p.bookingIds) && p.bookingIds.length > 0
    if (isBookingPayout) return sum
    return sum.plus(toDecimal(p.amount))
  }, new Prisma.Decimal(0))

  const { available, net } = computeAvailable(credits, debits, paid)

  return {
    credits,
    debits,
    paid,
    available,
    net,
    itemCount: eligibleItems.length,
    holdDays,
    asOf,
    eligibleItemIds: itemIds,
  }
}

export type StoreComparison = {
  storeId: string
  oldAvailable: number
  newAvailable: number
  delta: number
  credits: number
  debits: number
  paid: number
  itemCount: number
  items: ItemComparison[]
}

export type ItemComparison = {
  orderItemId: string
  vendorEarnings: number
  deliveredAt: Date | string | null
  deliveryConfirmedAt: Date | string | null
  oldEligible: boolean
  newEligible: boolean
  reason?: 'DELIVERY_NOT_CONFIRMED' | 'HOLD_PERIOD_NOT_ELAPSED' | 'OPEN_DISPUTE'
}

export type ComparisonReport = {
  stores: StoreComparison[]
  summary: {
    storesChecked: number
    storesWhereNewLessThanOld: number
    storesWhereNewGreaterThanOld: number
    totalDelta: number
  }
}

const RETURN_STATUSES_BLOCKING_CONFIRMATION = new Set([
  'PENDING',
  'ITEM_IN_TRANSIT',
  'ITEM_RECEIVED',
  'AWAITING_REFUND',
  'ESCALATED',
])

/** Legacy (pre-ledger) per-item eligibility: an item counts toward the old
 *  eligible earnings when its order is delivered/completed and paid. */
function legacyItemEligible(order: any): boolean {
  if (!order) return false
  if (!['DELIVERED', 'COMPLETED'].includes(order.status)) return false
  if (order.paymentStatus !== 'PAID') return false
  if (order.source === 'ONLINE') return true
  if (order.source === 'MANUAL') return order.payment?.status === 'PAID'
  return false
}

function assessNewEligibility(
  item: any,
  hasOpenCase: boolean,
  policy: PlatformPolicy | null,
  isEnabled: boolean,
  holdDays: number,
  asOf: Date
): { eligible: boolean; reason?: ItemComparison['reason'] } {
  const confirmAt = effectiveConfirmation(
    { deliveredAt: item.deliveredAt, deliveryConfirmedAt: item.deliveryConfirmedAt, hasOpenCase },
    policy ?? ({} as PlatformPolicy),
    hasOpenCase
  )
  if (!confirmAt) {
    return { eligible: false, reason: hasOpenCase ? 'OPEN_DISPUTE' : 'DELIVERY_NOT_CONFIRMED' }
  }
  const confirmTime = isEnabled && policy
    ? addBusinessDays(confirmAt, holdDays, policy.holidayList ?? [])
    : new Date(confirmAt.getTime() + holdDays * 24 * 60 * 60 * 1000)
  if (confirmTime.getTime() > asOf.getTime()) {
    return { eligible: false, reason: 'HOLD_PERIOD_NOT_ELAPSED' }
  }
  if (hasOpenCase) {
    return { eligible: false, reason: 'OPEN_DISPUTE' }
  }
  return { eligible: true }
}

export async function buildPayoutEligibilityComparison(
  client: LedgerClient,
  options: { limit?: number; now?: Date; holdDays?: number } = {}
): Promise<ComparisonReport> {
  const limit = options.limit ?? 50
  const now = options.now ?? new Date()
  const holdDays = options.holdDays ?? getPayoutHoldDays()
  const isEnabled = isBusinessDayPayoutEnabled()
  const policy = isEnabled ? await getPolicy() : null
  const stores: StoreComparison[] = []
  let cursor: string | undefined
  let hasMore = true
  let storesChecked = 0
  let less = 0
  let greater = 0
  let totalDelta = 0

  while (hasMore) {
    const page = await client.store.findMany({
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      select: { id: true, userId: true },
    })
    if (page.length === 0) break

    for (const store of page) {
      const count = await client.orderItem.count({
        where: {
          product: { storeId: store.id },
          order: { status: { in: ['DELIVERED', 'COMPLETED'] } },
        },
      })
      if (count === 0) continue

      storesChecked += 1

      const oldAvailable = store.userId
        ? await getLegacyEligibleEarnings(client, store.userId)
        : 0

      const balance = await computeStoreBalance(client, { storeId: store.id, now, holdDays })

      const newAvailable = Number(balance.available.toString())
      const delta = newAvailable - oldAvailable

      if (newAvailable < oldAvailable) less += 1
      if (newAvailable > oldAvailable) greater += 1
      totalDelta += delta

      // Per-item before/after eligibility with the reason for each difference.
      const itemRows = (await client.orderItem.findMany({
        where: {
          product: { storeId: store.id },
          order: { status: { in: ['DELIVERED', 'COMPLETED'] } },
        },
        select: {
          id: true,
          vendorEarnings: true,
          deliveredAt: true,
          deliveryConfirmedAt: true,
          order: { select: { status: true, paymentStatus: true, source: true, payment: { select: { status: true } } } },
        },
      } as any)) as any[]

      const openCases =
        itemRows.length > 0 && typeof client?.returnRequest?.findMany === 'function'
          ? await client.returnRequest.findMany({
              where: {
                orderItemId: { in: itemRows.map((i) => i.id) },
                status: { in: [...RETURN_STATUSES_BLOCKING_CONFIRMATION] as ReturnStatus[] },
              },
              select: { orderItemId: true },
            })
          : []
      const heldItemIds = new Set(openCases.map((r: any) => r.orderItemId))

      const items: ItemComparison[] = itemRows.map((item) => {
        const order = (item as any).order
        const oldEligible = legacyItemEligible(order)
        const { eligible: newEligible, reason } = assessNewEligibility(
          item,
          heldItemIds.has(item.id),
          policy,
          isEnabled,
          holdDays,
          now
        )
        const comparison: ItemComparison = {
          orderItemId: item.id,
          vendorEarnings: Number(item.vendorEarnings ?? 0),
          deliveredAt: item.deliveredAt,
          deliveryConfirmedAt: item.deliveryConfirmedAt,
          oldEligible,
          newEligible,
        }
        if (oldEligible !== newEligible) {
          comparison.reason = reason
        }
        return comparison
      })

      stores.push({
        storeId: store.id,
        oldAvailable,
        newAvailable,
        delta,
        credits: Number(balance.credits.toString()),
        debits: Number(balance.debits.toString()),
        paid: Number(balance.paid.toString()),
        itemCount: balance.itemCount,
        items,
      })
    }

    if (page.length < limit) hasMore = false
    cursor = page[page.length - 1].id
  }

  return {
    stores,
    summary: {
      storesChecked,
      storesWhereNewLessThanOld: less,
      storesWhereNewGreaterThanOld: greater,
      totalDelta,
    },
  }
}
