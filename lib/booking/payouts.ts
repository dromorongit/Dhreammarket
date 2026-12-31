import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { getDisputeWindowHours } from '@/lib/feature-flags'
import { getCommissionRate } from '@/lib/revenue'
import { computeRefund, type RefundAction } from './policy'
import { decimalToNumber } from './types'
import { detectOwedBookings, type RefundOwedBooking } from './refunds-owed'

/**
 * A booking is payout-eligible when it is COMPLETED, a customer-initiated late
 * cancel, a customer no-show, or a REFUNDED booking only partly refunded; the
 * dispute window has passed; there is no open dispute; it was paid online; and
 * it is not already part of a payout.
 *
 * Kept share = online paid minus the larger of the amount due to the customer
 * and the amount already refunded. A failed or pending refund never pays out
 * to the vendor.
 *
 * Excluded: vendor cancels, provider no-shows, open disputes, and anything
 * already in a payout.
 */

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

export async function getPayoutEligibleBookings(vendorId: string, prisma?: Prisma.TransactionClient): Promise<PayoutEligibleBooking[]> {
  const db = prisma ?? getPrisma()
  const windowHours = getDisputeWindowHours()
  const windowMs = windowHours * 60 * 60 * 1000
  const cutoff = new Date(Date.now() - windowMs)

  const commissionRate = await getCommissionRate()

  const alreadyPaidOut = await db.vendorPayout.findMany({
    where: {
      vendorId,
      status: { notIn: ['CANCELLED', 'FAILED'] },
    },
    select: { bookingIds: true },
  })
  const paidOutBookingIds = new Set<string>()
  for (const payout of alreadyPaidOut) {
    for (const id of payout.bookingIds ?? []) paidOutBookingIds.add(String(id))
  }

  const bookings = await db.booking.findMany({
    where: {
      vendorId,
      status: { in: ['COMPLETED', 'CANCELLED', 'NO_SHOW', 'REFUNDED'] },
      source: 'ONLINE',
      // Include bookings with no dispute row as well as bookings whose dispute
      // is closed. A plain `NOT: { status: ... }` on the relation wrongly
      // requires a dispute row to exist (LEFT JOIN ... IS NOT NULL), which
      // would drop every dispute-free COMPLETED/REFUNDED booking.
      OR: [
        { dispute: null },
        { dispute: { status: { not: { in: ['OPEN', 'UNDER_REVIEW'] } } } },
      ],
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
          unapplied: true,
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
      case 'RESCHEDULED': {
        // Not terminal: a rescheduled booking keeps its paid slot and stays
        // payable until it completes, is cancelled or no-shows. Skipping it
        // here (rather than falling through) keeps that explicit.
        continue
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
      // Unapplied payments (duplicate / late / wrong-amount charges) cannot pay
      // for this booking, so they never count toward the vendor payout and
      // their refunds are ignored too.
      if (payment.unapplied) continue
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

    // Amount due is the total target: a dispute or admin figure overrides
    // policy. Read from the claim intent if present. Can't go below what's
    // already refunded.
    const intentAmountPesewas = booking.refundClaims?.[0]?.intent
      ? typeof booking.refundClaims[0].intent === 'object' && booking.refundClaims[0].intent !== null && !Array.isArray(booking.refundClaims[0].intent)
        && typeof (booking.refundClaims[0].intent as { amountDueGhs?: number }).amountDueGhs === 'number'
        ? Math.round((booking.refundClaims[0].intent as { amountDueGhs: number }).amountDueGhs * 100)
        : 0
      : 0
    const amountDuePesewas = Math.max(intentAmountPesewas, policyRefundDuePesewas, refundedPesewas)

    // A REFUNDED booking whose refund was never actually confirmed
    // (refundedAmount === 0 and no claim intent) still owes the customer.
    if (booking.status === 'REFUNDED' && refundedPesewas === 0 && intentAmountPesewas === 0) continue

    // Held back = larger of amount due and amount refunded.
    const heldBackPesewas = Math.max(amountDuePesewas, refundedPesewas)
    const keptPesewas = Math.max(0, onlinePaidPesewas - heldBackPesewas)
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
