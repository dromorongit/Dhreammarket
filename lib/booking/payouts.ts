import { getPrisma } from '@/lib/prisma'
import { getDisputeWindowHours } from '@/lib/feature-flags'
import { getCommissionRate } from '@/lib/revenue'
import { computeRefund, type RefundAction } from './policy'
import { PAYSTACK_REFUND_MANUAL_CHECK } from './payments'
import { decimalToNumber } from './types'

/**
 * Extract the intended refund target (pesewas) from a booking's refund claim
 * intent. The intent stores the amount in GHS (`amount`) or directly in
 * pesewas (`targetRefundPesewas`). Returns 0 when there is no claim or the
 * intent is not a refund.
 */
function intendedRefundPesewasFromClaim(claims: Array<{ intent: unknown } | null> | undefined): number {
  const claim = claims?.[0]
  if (!claim || !claim.intent || typeof claim.intent !== 'object' || Array.isArray(claim.intent)) return 0
  const intent = claim.intent as { amount?: number; targetRefundPesewas?: number; outcome?: string }
  if (intent.outcome !== 'REFUND') return 0
  if (typeof intent.targetRefundPesewas === 'number') return intent.targetRefundPesewas
  if (typeof intent.amount === 'number') return Math.round(intent.amount * 100)
  return 0
}

export interface PayoutEligibleBooking {
  id: string
  storeId: string
  vendorId: string
  totalAmount: number
  currency: string
  completedAt: Date | null
  onlinePaidPesewas: number
  refundedPesewas: number
  platformFeePesewas: number
  payoutPesewas: number
  payments: Array<{
    id: string
    status: string
    amount: number
    paystackRef: string | null
    refundedAmount: number
  }>
}

/**
 * A booking is payout-eligible when it is COMPLETED, a customer-initiated late
 * cancel, a customer no-show, or a REFUNDED booking only partly refunded; the
 * dispute window has passed; there is no open dispute; it was paid online; and
 * it is not already part of a payout.
 *
 * Kept share = online paid minus the policy refund due to the customer (or
 * minus what was actually refunded, if more). A failed or pending refund never
 * pays out to the vendor.
 *
 * Excluded: vendor cancels, provider no-shows, offline/manual-check payments,
 * open disputes, and anything already in a payout.
 */
export async function getPayoutEligibleBookings(vendorId: string): Promise<PayoutEligibleBooking[]> {
  const windowHours = getDisputeWindowHours()
  const windowMs = windowHours * 60 * 60 * 1000
  const cutoff = new Date(Date.now() - windowMs)

  const commissionRate = await getCommissionRate()

  const alreadyPaidOut = await getPrisma().vendorPayout.findMany({
    where: { vendorId },
    select: { bookingIds: true },
  })
  const paidOutBookingIds = new Set<string>()
  for (const payout of alreadyPaidOut) {
    for (const id of payout.bookingIds ?? []) paidOutBookingIds.add(String(id))
  }

  const bookings = await getPrisma().booking.findMany({
    where: {
      vendorId,
      status: { in: ['COMPLETED', 'CANCELLED', 'NO_SHOW', 'REFUNDED'] },
      source: 'ONLINE',
      dispute: {
        NOT: {
          status: { in: ['OPEN', 'UNDER_REVIEW'] },
        },
      },
    },
    include: {
      payments: {
        select: {
          id: true,
          status: true,
          amount: true,
          currency: true,
          paystackRef: true,
          paystackRefundRef: true,
          refundedAmount: true,
        },
      },
      statusHistory: {
        select: { status: true, actorType: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      },
      vendorPenalties: { select: { type: true } },
      refundClaims: { select: { intent: true } },
    },
  })

  const results: PayoutEligibleBooking[] = []
  for (const booking of bookings) {
    if (paidOutBookingIds.has(booking.id)) continue

    // Money reserved for a refund pending manual check must never pay out.
    if (booking.payments.some((p) => p.paystackRefundRef === PAYSTACK_REFUND_MANUAL_CHECK)) continue

    let terminalAt: Date | null = null
    let action: RefundAction | null = null

    switch (booking.status) {
      case 'COMPLETED':
        terminalAt = booking.completedAt ?? null
        break
      case 'REFUNDED':
        terminalAt = booking.refundedAt ?? null
        break
      case 'CANCELLED': {
        terminalAt = booking.cancelledAt ?? null
        const last = booking.statusHistory?.[0]
        if (!last || last.actorType === 'CUSTOMER') {
          action = 'CUSTOMER_CANCEL'
        } else {
          continue // vendor-initiated cancellation: never pays out
        }
        break
      }
      case 'NO_SHOW': {
        terminalAt = booking.noShowAt ?? null
        const providerNoShow = booking.vendorPenalties?.some((p) => p.type === 'PROVIDER_NO_SHOW') ?? false
        if (providerNoShow) continue // provider no-show: never pays out
        action = 'CUSTOMER_NO_SHOW'
        break
      }
    }

    if (!terminalAt) continue
    if (new Date(terminalAt).getTime() > cutoff.getTime()) continue // still inside the dispute window

    let onlinePaidPesewas = 0
    let refundedPesewas = 0
    for (const payment of booking.payments) {
      if (payment.status === 'PAID' && payment.paystackRef) {
        onlinePaidPesewas += Math.round(Number(payment.amount) * 100)
      }
      refundedPesewas += Math.round(Number(payment.refundedAmount ?? 0) * 100)
    }

    // Policy refund due to the customer (a % of what was paid online). For
    // COMPLETED / REFUNDED bookings no additional cancel/no-show refund is due.
    let policyRefundDuePesewas = 0
    if (action) {
      const result = computeRefund(
        {
          id: booking.id,
          storeId: booking.storeId,
          startAt: booking.startAt,
          policySnapshot: booking.policySnapshot,
          payments: booking.payments,
        },
        action,
        terminalAt
      )
      policyRefundDuePesewas = Math.round((onlinePaidPesewas * result.refundPct) / 100)
    }

    // The customer is still owed up to the claim intent target (the refund the
    // admin asked Paystack to send). A REFUNDED booking with 30 confirmed plus
    // 20 failed (intent 50) must not pay the vendor the customer's 20. Use the
    // intended target, not just "refunded > 0".
    const intendedRefundPesewas = intendedRefundPesewasFromClaim(booking.refundClaims)

    // A REFUNDED booking whose refund was never actually confirmed
    // (refundedAmount === 0 and no claim intent, e.g. a released/failed refund
    // with no remaining intent) still owes the customer. Never pay the vendor
    // until the refund lands.
    if (booking.status === 'REFUNDED' && refundedPesewas === 0 && intendedRefundPesewas === 0) continue

    // Kept share = online paid minus the policy refund due, minus the confirmed
    // refunds, minus the intended-but-unconfirmed refund target. A failed or
    // pending refund never pays out to the vendor.
    const keptPesewas = Math.max(0, onlinePaidPesewas - Math.max(policyRefundDuePesewas, refundedPesewas, intendedRefundPesewas))
    const platformFeePesewas = Math.round(keptPesewas * commissionRate)
    const payoutPesewas = keptPesewas - platformFeePesewas

    results.push({
      id: booking.id,
      storeId: booking.storeId,
      vendorId: booking.vendorId,
      totalAmount: decimalToNumber(booking.totalAmount),
      currency: booking.currency,
      completedAt: booking.completedAt,
      onlinePaidPesewas,
      refundedPesewas,
      platformFeePesewas,
      payoutPesewas: Math.max(0, payoutPesewas),
      payments: booking.payments.map((p) => ({
        id: p.id,
        status: p.status,
        amount: decimalToNumber(p.amount),
        paystackRef: p.paystackRef,
        refundedAmount: decimalToNumber(p.refundedAmount),
      })),
    })
  }

  return results
}

export function pesewasToGhsDisplay(pesewas: number): number {
  return pesewas / 100
}
