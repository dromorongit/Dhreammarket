import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { findTransitionRule, getActorFromRole } from '@/lib/booking/state-machine'
import { refundBookingPayment } from '@/lib/booking/payments'
import { computePolicyOwed, type RefundAction } from '@/lib/booking/refunds-owed'
import {
  claimRefundBooking,
  updateRefundClaimProgress,
  releaseRefundClaim,
  emptyProgress,
  getRefundClaim,
  refundMoneySent,
  refundIntentChanged,
  type RefundClaimProgress,
} from '@/lib/booking/refund-guard'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { createAuditLog } from '@/lib/audit-log'
import { logError } from '@/lib/logger'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string }
}

function toPesewas(amount: number): number {
  return Math.round(amount * 100)
}

function paymentRemaining(amount: unknown, refundedAmount: unknown): number {
  return toPesewas(Number(amount)) - toPesewas(Number(refundedAmount ?? 0))
}

/**
 * Derive the refund action used to compute the policy-owed figure for a booking
 * the admin is refunding. Vendor-initiated / provider no-show / completed /
 * disputed bookings are owed the full payable; customer-initiated cancel /
 * no-show follow the policy percentage.
 */
function owedActionFor(
  status: string,
  cancellationReason: string | null,
  vendorPenalties: Array<{ type: string }> | undefined
): RefundAction {
  if (status === 'CANCELLED') {
    const reason = (cancellationReason ?? '').trim()
    if (reason.startsWith('Declined by vendor') || reason === 'Cancelled by vendor') {
      return 'VENDOR_CANCEL'
    }
    return 'CUSTOMER_CANCEL'
  }
  if (status === 'NO_SHOW') {
    return vendorPenalties?.some((penalty) => penalty.type === 'PROVIDER_NO_SHOW')
      ? 'PROVIDER_NO_SHOW'
      : 'CUSTOMER_NO_SHOW'
  }
  // PENDING, COMPLETED, DISPUTED and any other status: the full payable is owed.
  return 'VENDOR_CANCEL'
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const rateLimitCheck = rateLimit('admin-orders')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  let id: string
  try {
    ;({ id } = await params)
  } catch {
    return NextResponse.json({ error: 'Invalid booking id' }, { status: 400 })
  }

  try {
    const admin = await requireAdmin()
    if (admin instanceof NextResponse) {
      return admin
    }

    let body: Record<string, unknown>
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const reason = typeof body.reason === 'string' ? body.reason.trim() : undefined
    const amount = typeof body.amount === 'number' ? body.amount : undefined
    const paymentId = typeof body.paymentId === 'string' ? body.paymentId : undefined
    const override = typeof body.override === 'boolean' && body.override

    if (!reason) {
      return NextResponse.json({ error: 'Reason is required' }, { status: 400 })
    }
    if (amount !== undefined && amount <= 0) {
      return NextResponse.json({ error: 'amount must be greater than 0' }, { status: 400 })
    }

    const claimToken = `refund-${id}-${Date.now()}`
    const intent = {
      outcome: 'REFUND',
      amount,
      reason,
      claimToken,
      claimedAt: new Date().toISOString(),
    }

    const booking = await getPrisma().booking.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, email: true } },
        vendor: { select: { id: true, email: true } },
        payments: {
          select: {
            id: true,
            status: true,
            amount: true,
            currency: true,
            paystackRef: true,
            refundedAmount: true,
            refundPendingAmount: true,
          },
          orderBy: { createdAt: 'asc' },
        },
        vendorPenalties: { select: { type: true } },
      },
    })

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    const isAlreadyRefunded = booking.status === 'REFUNDED'

    // A claim row that already holds an intent and has sent money cannot be
    // re-opened with a different amount - lock or not.
    const existingClaim = await getRefundClaim(id)
    if (
      existingClaim &&
      existingClaim.intent !== null &&
      refundMoneySent(existingClaim.progress) &&
      refundIntentChanged(existingClaim.intent, { outcome: 'REFUND', amount })
    ) {
      return NextResponse.json(
        {
          error:
            'This refund already has a different amount and money was sent; it cannot be changed',
        },
        { status: 400 },
      )
    }

    const actorType = getActorFromRole(admin.role)

    const targetPayments = paymentId
      ? booking.payments.filter((p) => p.id === paymentId)
      : booking.payments.filter((p) => p.status === 'PAID')

    if (targetPayments.length === 0) {
      await releaseRefundClaim(id)
      return NextResponse.json(
        { error: 'No payable payments found for this booking' },
        { status: 409 },
      )
    }

    let totalRemaining = 0
    for (const payment of targetPayments) {
      totalRemaining += paymentRemaining(payment.amount, payment.refundedAmount)
    }

    // A REFUNDED booking is not rejected outright. When a confirmed refund was
    // later rolled back by Paystack (refund.failed), the booking still shows
    // REFUNDED while the customer is unpaid. The shortfall (intended minus
    // confirmed plus pending) is owed and retryable for the shortfall only,
    // without changing the booking status. When nothing is owed it is still 409.
    const confirmedTotal = targetPayments.reduce(
      (sum, payment) => sum + toPesewas(Number(payment.refundedAmount ?? 0)),
      0,
    )
    const pendingTotal = targetPayments.reduce(
      (sum, payment) => sum + toPesewas(Number(payment.refundPendingAmount ?? 0)),
      0,
    )
    const intendedPesewas = amount !== undefined ? toPesewas(amount) : totalRemaining
    const shortfallPesewas = intendedPesewas - confirmedTotal - pendingTotal

    if (isAlreadyRefunded && shortfallPesewas <= 0) {
      return NextResponse.json(
        { error: 'Nothing owed on this already-refunded booking' },
        { status: 409 },
      )
    }

    const claim = await claimRefundBooking(id, intent)
    if (!claim.claimed) {
      return NextResponse.json(
        { error: 'Refund is already being processed for this booking' },
        { status: 409 },
      )
    }

    const owedResult = computePolicyOwed({
      payments: booking.payments ?? [],
      policySnapshot: booking.policySnapshot,
      startAt: booking.startAt,
      action: owedActionFor(booking.status, booking.cancellationReason, booking.vendorPenalties),
      now: new Date(),
    })
    const owedPesewas = Math.round(owedResult.owed * 100)
    const maxRefundablePesewas = isAlreadyRefunded ? shortfallPesewas : totalRemaining
    const effectiveAmountPesewas = isAlreadyRefunded
      ? Math.min(intendedPesewas, shortfallPesewas)
      : amount !== undefined
        ? toPesewas(amount)
        : totalRemaining

    if (effectiveAmountPesewas > owedPesewas && !override) {
      await releaseRefundClaim(id)
      return NextResponse.json(
        { error: `amount exceeds policy-owed refund (owed ${owedResult.owed} ${booking.currency})` },
        { status: 400 },
      )
    }

    if (override && effectiveAmountPesewas > owedPesewas) {
      await createAuditLog({
        userId: admin.userId,
        userRole: admin.role,
        action: 'ORDER_REFUNDED',
        entityType: 'BOOKING',
        entityId: booking.id,
        afterData: {
          reason,
          amount,
          override: true,
          owed: owedResult.owed,
          currency: booking.currency,
          effectiveAmountPesewas,
          owedPesewas,
        },
      })
    }

    const targetPesewas = isAlreadyRefunded
      ? Math.min(intendedPesewas, shortfallPesewas)
      : amount !== undefined
        ? toPesewas(amount)
        : totalRemaining

    if (amount !== undefined && toPesewas(amount) > maxRefundablePesewas) {
      await releaseRefundClaim(id)
      return NextResponse.json(
        { error: 'amount exceeds refundable amount' },
        { status: 400 },
      )
    }

    const progress: RefundClaimProgress = emptyProgress(targetPesewas)

    if (claim.existingProgress) {
      progress.refunds = claim.existingProgress.refunds
      progress.refundLeft = claim.existingProgress.refundLeft
      progress.complete = claim.existingProgress.complete
    }

    let amountLeft = claim.existingProgress ? claim.existingProgress.refundLeft : targetPesewas

    for (const payment of targetPayments) {
      if (amountLeft <= 0) break
      const remaining = paymentRemaining(payment.amount, payment.refundedAmount)
      if (remaining <= 0) continue

      const amountPesewas = Math.min(amountLeft, remaining)
      const online = !!payment.paystackRef
      const result = await refundBookingPayment(
        payment.id,
        amountPesewas,
        `Admin manual refund: ${reason}`,
        undefined,
        !online,
      )

      progress.refunds.push({
        paymentId: payment.id,
        amountPesewas,
        online,
        success: result.success,
        error: result.error,
      })

      if (result.success) {
        amountLeft -= amountPesewas
        progress.refundLeft -= amountPesewas
      }

      await updateRefundClaimProgress(id, progress)
    }

    const allSucceeded = amountLeft === 0 && progress.refunds.every((r) => r.success)

    if (!allSucceeded) {
      progress.complete = false
      await updateRefundClaimProgress(id, progress)
      await releaseRefundClaim(id)
      return NextResponse.json(
        {
          error: 'Refund incomplete; booking remains unchanged',
          refunded: progress.refunds
            .filter((r) => r.success)
            .reduce((sum, r) => sum + r.amountPesewas, 0),
          target: progress.refunds.reduce((sum, r) => sum + r.amountPesewas, 0) - progress.refundLeft,
          refunds: progress.refunds,
        },
        { status: 409 },
      )
    }

    // An already-REFUNDED booking keeps its status; only the shortfall is paid
    // out, so no REFUNDED -> REFUNDED state-machine transition is required.
    if (!isAlreadyRefunded) {
      const rule = findTransitionRule(booking.status as any, 'REFUNDED', actorType)
      if (!rule) {
        await releaseRefundClaim(id)
        return NextResponse.json(
          { error: `Transition ${booking.status} -> REFUNDED not allowed for admin` },
          { status: 409 },
        )
      }
    }

    const updatedBooking = await getPrisma().$transaction(async (tx) => {
      if (isAlreadyRefunded) {
        // Status unchanged: only the shortfall is paid out, no state transition.
        return booking
      }

      const updated = await tx.booking.update({
        where: { id: booking.id },
        data: { status: 'REFUNDED', refundedAt: new Date() },
        include: {
          customer: { select: { id: true, email: true } },
          vendor: { select: { id: true, email: true } },
        },
      })

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          status: 'REFUNDED',
          changedBy: admin.userId,
          actorType,
          notes: `Admin manual refund: ${reason}`,
          metadata: { reason, refunds: progress.refunds } as any,
        },
      })

      return updated
    })

    progress.complete = true
    await updateRefundClaimProgress(id, progress)
    // Keep the claim row for the audit trail: only release the claim lock,
    // never delete the row.
    await releaseRefundClaim(id)

    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.DISPUTE_RESOLVED,
        'Refund Processed',
        `A refund has been processed for your booking "${booking.id}". Reason: ${reason}`
      )
    }
    if (booking.vendorId) {
      await createNotification(
        booking.vendorId,
        NotificationType.DISPUTE_RESOLVED,
        'Refund Processed',
        `A refund has been processed for booking "${booking.id}". Reason: ${reason}`
      )
    }

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'ORDER_REFUNDED',
      entityType: 'BOOKING',
      entityId: booking.id,
      afterData: { reason, refunds: progress.refunds, bookingStatus: updatedBooking.status },
    })

    return NextResponse.json({
      message: 'Manual refund processed',
      bookingId: booking.id,
      reason,
      refunds: progress.refunds,
      booking: updatedBooking,
    })
    } catch (error) {
      await releaseRefundClaim(id).catch(() => {
        // ignore
      })
      logError('Admin manual refund failed', error)
      return NextResponse.json({ error: 'Failed to process refund' }, { status: 500 })
    }
}
