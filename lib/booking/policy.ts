import { Prisma } from '@prisma/client'
import { ghsToPesewas } from './types'

export type RefundAction = 'CUSTOMER_CANCEL' | 'VENDOR_CANCEL' | 'CUSTOMER_NO_SHOW' | 'PROVIDER_NO_SHOW' | 'RESCHEDULE'

export interface PolicyFields {
  depositPct: number
  cancelWindowHours: number
  cancelRefundPct: number
  lateCancelWindowHours: number
  lateCancelRefundPct: number
  noShowRefundPct: number
  providerNoShowRefundPct: number
  lateArrivalMins: number
  rescheduleWindowHours: number
}

export const DEFAULT_POLICY: PolicyFields = {
  depositPct: 20,
  cancelWindowHours: 24,
  cancelRefundPct: 100,
  lateCancelWindowHours: 2,
  lateCancelRefundPct: 50,
  noShowRefundPct: 0,
  providerNoShowRefundPct: 100,
  lateArrivalMins: 15,
  rescheduleWindowHours: 24,
}

export const MAX_RESCHEDULES_ENV = 'MAX_RESCHEDULES'

export function getMaxReschedules(): number {
  const parsed = Number(process.env[MAX_RESCHEDULES_ENV])
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2
}

export interface RefundInputBooking {
  id: string
  storeId: string
  startAt: Date | string
  policySnapshot: Prisma.JsonValue | null
  payments?: Array<{
    id: string
    status: string
    amount: Prisma.Decimal | number | string
    refundedAmount?: Prisma.Decimal | number | string | null
  }> | null
  rescheduleCount?: number
}

export interface ComputeRefundPenalty {
  type: 'VENDOR_CANCEL' | 'PROVIDER_NO_SHOW'
  note: string
}

export interface ComputeRefundReschedule {
  allowed: boolean
  maxReschedules: number
  currentReschedules: number
  reason?: string
}

export interface ComputeRefundResult {
  action: RefundAction
  refundPct: number
  payable: Prisma.Decimal
  refundAmount: Prisma.Decimal
  reason: string
  penalty?: ComputeRefundPenalty
  reschedule?: ComputeRefundReschedule
}

function asNumber(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function toDecimal(value: Prisma.Decimal | number | string): Prisma.Decimal {
  if (value instanceof Prisma.Decimal) return value
  return new Prisma.Decimal(value)
}

/**
 * Read policy fields from the booking's policySnapshot ONLY. Never the live
 * service_policies row. Missing fields fall back to the global defaults so a
 * booking is always evaluated under the policy that applied when it was made.
 */
export function getPolicyFields(snapshot: Prisma.JsonValue | null): PolicyFields {
  const raw = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? (snapshot as Record<string, unknown>) : {}

  return {
    depositPct: asNumber(raw.depositPct, DEFAULT_POLICY.depositPct),
    cancelWindowHours: asNumber(raw.cancelWindowHours, DEFAULT_POLICY.cancelWindowHours),
    cancelRefundPct: asNumber(raw.cancelRefundPct, DEFAULT_POLICY.cancelRefundPct),
    lateCancelWindowHours: asNumber(raw.lateCancelWindowHours, DEFAULT_POLICY.lateCancelWindowHours),
    lateCancelRefundPct: asNumber(raw.lateCancelRefundPct, DEFAULT_POLICY.lateCancelRefundPct),
    noShowRefundPct: asNumber(raw.noShowRefundPct, DEFAULT_POLICY.noShowRefundPct),
    providerNoShowRefundPct: asNumber(raw.providerNoShowRefundPct, DEFAULT_POLICY.providerNoShowRefundPct),
    lateArrivalMins: asNumber(raw.lateArrivalMins, DEFAULT_POLICY.lateArrivalMins),
    rescheduleWindowHours: asNumber(raw.rescheduleWindowHours, DEFAULT_POLICY.rescheduleWindowHours),
  }
}

/**
 * Amount actually paid and not yet refunded across the booking's payments.
 */
export function paidNotRefunded(payments: RefundInputBooking['payments']): Prisma.Decimal {
  let total = new Prisma.Decimal(0)
  for (const payment of payments ?? []) {
    if (!payment || payment.status !== 'PAID') continue
    const amount = toDecimal(payment.amount)
    const refunded = payment.refundedAmount ? toDecimal(payment.refundedAmount) : new Prisma.Decimal(0)
    const remaining = amount.minus(refunded)
    if (remaining.gt(0)) {
      total = total.plus(remaining)
    }
  }
  return total
}

export function hoursBeforeStart(booking: RefundInputBooking, now: Date): number {
  const startAt = new Date(booking.startAt)
  return (startAt.getTime() - now.getTime()) / (60 * 60 * 1000)
}

export function minutesSinceStart(booking: RefundInputBooking, now: Date): number {
  const startAt = new Date(booking.startAt)
  return (now.getTime() - startAt.getTime()) / (60 * 1000)
}

/**
 * Compute the refund for a booking action using the snapshot policy only.
 * Refund is a percentage of the amount actually paid and not yet refunded,
 * and is never more than that amount.
 */
export function computeRefund(booking: RefundInputBooking, action: RefundAction, now: Date): ComputeRefundResult {
  const policy = getPolicyFields(booking.policySnapshot)
  const hours = hoursBeforeStart(booking, now)
  const minsSinceStart = minutesSinceStart(booking, now)
  const payable = paidNotRefunded(booking.payments)

  let refundPct = 0
  let reason = ''
  let penalty: ComputeRefundPenalty | undefined
  let reschedule: ComputeRefundReschedule | undefined

  switch (action) {
    case 'CUSTOMER_CANCEL':
      if (hours >= policy.cancelWindowHours) {
        refundPct = policy.cancelRefundPct
        reason = `Cancelled ${policy.cancelWindowHours} or more hours before start`
      } else if (hours >= policy.lateCancelWindowHours) {
        refundPct = policy.lateCancelRefundPct
        reason = `Cancelled between ${policy.lateCancelWindowHours} and ${policy.cancelWindowHours} hours before start`
      } else {
        reason = 'Cancelled inside the late-cancellation window'
      }
      break

    case 'VENDOR_CANCEL':
      refundPct = 100
      reason = 'Cancelled by vendor'
      penalty = { type: 'VENDOR_CANCEL', note: `Vendor cancelled booking ${booking.id}` }
      break

    case 'CUSTOMER_NO_SHOW':
      refundPct = policy.noShowRefundPct
      reason = 'Customer no-show'
      break

    case 'PROVIDER_NO_SHOW':
      refundPct = policy.providerNoShowRefundPct
      reason = 'Provider no-show'
      penalty = { type: 'PROVIDER_NO_SHOW', note: `Provider no-show for booking ${booking.id}` }
      break

    case 'RESCHEDULE': {
      const maxReschedules = getMaxReschedules()
      const currentReschedules = Number(booking.rescheduleCount ?? 0)
      const allowed = hours >= policy.rescheduleWindowHours && currentReschedules < maxReschedules
      if (!allowed) {
        reason =
          hours < policy.rescheduleWindowHours
            ? `Reschedule must be requested at least ${policy.rescheduleWindowHours} hours before start`
            : `Maximum ${maxReschedules} reschedules reached for this booking`
      } else {
        reason = 'Deposit carries over to the rescheduled booking'
      }
      reschedule = { allowed, maxReschedules, currentReschedules, reason: allowed ? undefined : reason }
      break
    }
  }

  const refundAmount = payable.mul(refundPct).div(100)
  const capped = refundAmount.greaterThan(payable)
  const finalAmount = capped ? payable : refundAmount

  return {
    action,
    refundPct,
    payable,
    refundAmount: finalAmount,
    reason,
    ...(penalty ? { penalty } : {}),
    ...(reschedule ? { reschedule } : {}),
  }
}

export interface RefundApplicationOptions {
  booking: RefundInputBooking
  action: RefundAction
  now: Date
  reason: string
  refundBookingPayment: (paymentId: string, amountPesewas: number, reason: string) => Promise<{ success: boolean; error?: string }>
}

/**
 * Initiate Paystack refunds for the computed amount, paying out of paid and
 * not-yet-refunded payments until the computed amount is covered. The booking
 * only moves to REFUNDED once Paystack confirms via the existing webhook flow.
 */
export async function applyComputedRefund(options: RefundApplicationOptions): Promise<{
  result: ComputeRefundResult
  applied: number // pesewas actually sent to Paystack
  skipped: boolean
  error?: string
}> {
  const { booking, action, now, reason, refundBookingPayment } = options
  const result = computeRefund(booking, action, now)

  if (action === 'RESCHEDULE' || result.refundAmount.isZero()) {
    return { result, applied: 0, skipped: true }
  }

  let remaining = result.refundAmount
  let appliedPesewas = 0

  for (const payment of booking.payments ?? []) {
    if (!payment || remaining.isZero()) break
    if (payment.status !== 'PAID') continue

    const amount = new Prisma.Decimal(payment.amount)
    const alreadyRefunded = payment.refundedAmount ? new Prisma.Decimal(payment.refundedAmount) : new Prisma.Decimal(0)
    const paymentPayable = amount.minus(alreadyRefunded)
    if (!paymentPayable.gt(0)) continue

    const chunk = remaining.lessThan(paymentPayable) ? remaining : paymentPayable
    const amountPesewas = ghsToPesewas(chunk)
    if (amountPesewas <= 0) continue

    const refundResult = await refundBookingPayment(payment.id, amountPesewas, reason)
    if (!refundResult.success) {
      return { result, applied: appliedPesewas, skipped: false, error: `Refund failed for payment ${payment.id}: ${refundResult.error}` }
    }

    appliedPesewas += amountPesewas
    remaining = remaining.minus(chunk)
  }

  return { result, applied: appliedPesewas, skipped: false }
}
