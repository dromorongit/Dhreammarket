import { getPrisma } from '@/lib/prisma'
import { normalizeGhanaPhoneNumber } from '@/lib/phone'
import { getPolicyFields } from './policy'

export const RELIABILITY_WINDOW_DAYS = 90
export const MIN_SAMPLE_FOR_RATES = 5

export interface ReliabilityCounts {
  accepted: number
  declined: number
  timedOut: number
  checkedIn: number
  onTime: number
  reachedStart: number
  completed: number
  providerNoShow: number
  vendorCancellations: number
  customerCancellations: number
  disputeResolvedVendor: number
  totalBookings: number
  responseSamples: number
  responseMinutes: number[]
  customers: number
  repeatCustomers: number
}

export interface ReliabilityResult {
  storeId: string
  sampleSize: number
  newProvider: boolean
  acceptanceRate: number | null
  onTimeRate: number | null
  completionRate: number | null
  noShowRate: number | null
  cancellationRate: number | null
  medianResponseMins: number | null
  repeatClientRate: number | null
  checkInsCounted: number
  counts: ReliabilityCounts
  updatedAt: Date
}

function isVendorInitiatedCancellation(booking: any): boolean {
  if (booking.status !== 'CANCELLED') return false
  const last = (booking.statusHistory ?? []).slice().sort((a: any, b: any) =>
    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  )[0]
  return last ? last.actorType !== 'CUSTOMER' : true
}

function isCustomerCancellation(booking: any): boolean {
  if (booking.status !== 'CANCELLED') return false
  const last = (booking.statusHistory ?? []).slice().sort((a: any, b: any) =>
    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  )[0]
  return last ? last.actorType === 'CUSTOMER' : false
}

function disputeResolvedInVendorFavor(booking: any): boolean {
  return booking.dispute ? booking.dispute.status === 'RESOLVED_VENDOR' : false
}

function reachedStartTime(booking: any, now: Date): boolean {
  return new Date(booking.startAt).getTime() <= now.getTime()
}

function minutesBetween(a: Date | string | null, b: Date | string | null): number | null {
  if (!a || !b) return null
  return (new Date(b).getTime() - new Date(a).getTime()) / 60000
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid]
}

export async function computeStoreReliability(
  storeId: string,
  now: Date = new Date(),
  prisma = getPrisma()
): Promise<ReliabilityResult> {
  const windowStart = new Date(now.getTime() - RELIABILITY_WINDOW_DAYS * 86400000)

  const bookings = await prisma.booking.findMany({
    where: {
      storeId,
      createdAt: { gte: windowStart, lte: now },
    },
    include: {
      service: { select: { id: true, bookingMode: true } },
      dispute: { select: { id: true, status: true } },
      statusHistory: {
        select: { status: true, actorType: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      },
      customer: { select: { id: true } },
    },
  })

  const counts: ReliabilityCounts = {
    accepted: 0,
    declined: 0,
    timedOut: 0,
    checkedIn: 0,
    onTime: 0,
    reachedStart: 0,
    completed: 0,
    providerNoShow: 0,
    vendorCancellations: 0,
    customerCancellations: 0,
    disputeResolvedVendor: 0,
    totalBookings: bookings.length,
    responseSamples: 0,
    responseMinutes: [],
    customers: 0,
    repeatCustomers: 0,
  }

  const completedByCustomer = new Map<string, { completed: number; phone?: string | null }>()
  const guestByPhone = new Map<string, { completed: number }>()

  for (const booking of bookings) {
    const policy = getPolicyFields(booking.policySnapshot)
    const reached = reachedStartTime(booking, now)
    const isReq = booking.service?.bookingMode === 'REQUEST'
    const custCancel = isCustomerCancellation(booking)
    const vendorCancel = isVendorInitiatedCancellation(booking)
    const disputeVendor = disputeResolvedInVendorFavor(booking)
    const excluded = custCancel || disputeVendor

    if (custCancel) counts.customerCancellations++
    if (vendorCancel) counts.vendorCancellations++
    if (disputeVendor) counts.disputeResolvedVendor++

    // Acceptance (REQUEST mode only): accepted / (accepted + declined + timed out)
    if (isReq) {
      if (booking.status === 'CONFIRMED') {
        counts.accepted++
      } else if (booking.status === 'REFUNDED') {
        counts.declined++
      } else if (booking.status === 'PENDING' && new Date(booking.startAt).getTime() < now.getTime()) {
        counts.timedOut++
      }

      // Response time: creation to accept/decline
      const resolveAt =
        booking.status === 'CONFIRMED'
          ? booking.confirmedAt
          : booking.status === 'REFUNDED'
            ? booking.cancelledAt ?? booking.refundedAt
            : null
      const mins = minutesBetween(booking.createdAt, resolveAt)
      if (mins != null && mins >= 0) {
        counts.responseSamples++
        counts.responseMinutes.push(mins)
      }
    }

    // On-time / completion / no-show denominators use bookings that reached start time
    if (reached) {
      counts.reachedStart++

      if (booking.status === 'COMPLETED') {
        counts.completed++
      }

      if (booking.checkedInAt) {
        counts.checkedIn++
        const lateThreshold = new Date(booking.startAt).getTime() + policy.lateArrivalMins * 60000
        if (new Date(booking.checkedInAt).getTime() <= lateThreshold) {
          counts.onTime++
        }
      }

      if (booking.status === 'NO_SHOW') {
        counts.providerNoShow++
      }
    }

    // Repeat client: customers with completed bookings (guests matched by phone)
    if (booking.status === 'COMPLETED') {
      if (booking.customerId) {
        const entry = completedByCustomer.get(booking.customerId) ?? { completed: 0 }
        entry.completed++
        completedByCustomer.set(booking.customerId, entry)
      } else if (booking.guestPhone) {
        const normalizedPhone = normalizeGhanaPhoneNumber(booking.guestPhone)
        const key = `guest:${normalizedPhone ?? booking.guestPhone}`
        const entry = guestByPhone.get(key) ?? { completed: 0 }
        entry.completed++
        guestByPhone.set(key, entry)
      }
    }
  }

  for (const entry of completedByCustomer.values()) {
    counts.customers++
    if (entry.completed >= 2) counts.repeatCustomers++
  }
  for (const entry of guestByPhone.values()) {
    counts.customers++
    if (entry.completed >= 2) counts.repeatCustomers++
  }

  const sampleSize = counts.totalBookings
  const newProvider = sampleSize < MIN_SAMPLE_FOR_RATES

  const acceptanceDenominator = counts.accepted + counts.declined + counts.timedOut
  const acceptanceRate =
    acceptanceDenominator > 0 ? Math.round((counts.accepted * 1000) / acceptanceDenominator) / 10 : null

  const onTimeRate = counts.checkedIn > 0 ? Math.round((counts.onTime * 1000) / counts.checkedIn) / 10 : null

  const completionDenominator = counts.reachedStart - counts.customerCancellations - counts.disputeResolvedVendor
  const completionRate =
    completionDenominator > 0 ? Math.round((counts.completed * 1000) / completionDenominator) / 10 : null

  const noShowDenominator = counts.reachedStart - counts.customerCancellations - counts.disputeResolvedVendor
  const noShowRate =
    noShowDenominator > 0 ? Math.round((counts.providerNoShow * 1000) / noShowDenominator) / 10 : null

  const cancellationRate =
    sampleSize > 0 ? Math.round((counts.vendorCancellations * 1000) / sampleSize) / 10 : null

  const medianResponseMins = median(counts.responseMinutes)
  const repeatClientRate =
    counts.customers > 0 ? Math.round((counts.repeatCustomers * 1000) / counts.customers) / 10 : null

  return {
    storeId,
    sampleSize,
    newProvider,
    acceptanceRate: newProvider ? null : acceptanceRate,
    onTimeRate: newProvider ? null : onTimeRate,
    completionRate: newProvider ? null : completionRate,
    noShowRate: newProvider ? null : noShowRate,
    cancellationRate: newProvider ? null : cancellationRate,
    medianResponseMins: newProvider ? null : medianResponseMins,
    repeatClientRate: newProvider ? null : repeatClientRate,
    checkInsCounted: counts.checkedIn,
    counts,
    updatedAt: now,
  }
}

export async function saveStoreReliability(
  storeId: string,
  metrics: ReliabilityResult,
  prisma = getPrisma()
): Promise<void> {
  await prisma.vendorReliability.upsert({
    where: { storeId },
    update: {
      acceptanceRate: metrics.newProvider ? 0 : (metrics.acceptanceRate ?? 0),
      onTimeRate: metrics.newProvider ? 0 : (metrics.onTimeRate ?? 0),
      completionRate: metrics.newProvider ? 0 : (metrics.completionRate ?? 0),
      noShowRate: metrics.newProvider ? 0 : (metrics.noShowRate ?? 0),
      cancellationRate: metrics.newProvider ? 0 : (metrics.cancellationRate ?? 0),
      medianResponseMins: metrics.newProvider ? 0 : (metrics.medianResponseMins ?? 0),
      repeatClientRate: metrics.newProvider ? 0 : (metrics.repeatClientRate ?? 0),
      sampleSize: metrics.sampleSize,
      updatedAt: metrics.updatedAt,
    },
    create: {
      storeId,
      acceptanceRate: metrics.newProvider ? 0 : (metrics.acceptanceRate ?? 0),
      onTimeRate: metrics.newProvider ? 0 : (metrics.onTimeRate ?? 0),
      completionRate: metrics.newProvider ? 0 : (metrics.completionRate ?? 0),
      noShowRate: metrics.newProvider ? 0 : (metrics.noShowRate ?? 0),
      cancellationRate: metrics.newProvider ? 0 : (metrics.cancellationRate ?? 0),
      medianResponseMins: metrics.newProvider ? 0 : (metrics.medianResponseMins ?? 0),
      repeatClientRate: metrics.newProvider ? 0 : (metrics.repeatClientRate ?? 0),
      sampleSize: metrics.sampleSize,
      updatedAt: metrics.updatedAt,
    },
  })
}

export async function recomputeAllStoreReliability(now: Date = new Date()): Promise<{ count: number }> {
  const prisma = getPrisma()
  const stores = await prisma.store.findMany({
    select: { id: true },
  })
  let count = 0
  for (const store of stores) {
    const metrics = await computeStoreReliability(store.id, now, prisma)
    await saveStoreReliability(store.id, metrics, prisma)
    count++
  }
  return { count }
}

export async function recomputeStoreReliability(storeId: string, now: Date = new Date()): Promise<ReliabilityResult> {
  const metrics = await computeStoreReliability(storeId, now)
  await saveStoreReliability(storeId, metrics)
  return metrics
}
