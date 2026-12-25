import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { findTransitionRule, getActorFromRole } from '@/lib/booking/state-machine'
import { refundBookingPayment } from '@/lib/booking/payments'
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
import { computePreview, toPesewas, totalRemainingPesewas, type DisputePayment } from '@/lib/dispute-resolution'
import { randomUUID } from 'crypto'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string }
}

type DisputeOutcome = 'CUSTOMER' | 'VENDOR' | 'SPLIT'

function paymentRemaining(amount: unknown, refundedAmount: unknown): number {
  return toPesewas(Number(amount)) - toPesewas(Number(refundedAmount ?? 0))
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const rateLimitCheck = rateLimit('admin-orders')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  let id: string
  let bookingId: string | null = null
  try {
    ;({ id } = await params)
  } catch {
    return NextResponse.json({ error: 'Invalid dispute id' }, { status: 400 })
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

    const outcomeRaw = body.outcome
    const notes = typeof body.notes === 'string' ? body.notes.trim() : undefined
    const amount = typeof body.amount === 'number' ? body.amount : undefined
    const percent = typeof body.percent === 'number' ? body.percent : undefined
    const claimToken =
      typeof body.claimToken === 'string' && body.claimToken.length > 0 ? body.claimToken : randomUUID()

    if (!outcomeRaw || !['CUSTOMER', 'VENDOR', 'SPLIT'].includes(outcomeRaw as DisputeOutcome)) {
      return NextResponse.json({ error: 'Valid outcome is required' }, { status: 400 })
    }
    const outcome: DisputeOutcome = outcomeRaw as DisputeOutcome
    if (!notes) {
      return NextResponse.json({ error: 'Notes are required' }, { status: 400 })
    }
    if (outcome === 'SPLIT' && amount === undefined && percent === undefined) {
      return NextResponse.json({ error: 'amount or percent is required for a split outcome' }, { status: 400 })
    }
    if (percent !== undefined && (percent < 0 || percent > 100)) {
      return NextResponse.json({ error: 'percent must be between 0 and 100' }, { status: 400 })
    }
    if (outcome === 'SPLIT' && amount !== undefined && amount <= 0) {
      return NextResponse.json({ error: 'amount must be greater than 0' }, { status: 400 })
    }

    const dispute = await getPrisma().bookingDispute.findUnique({
      where: { id },
      include: {
        booking: {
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
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    })

    if (!dispute) {
      return NextResponse.json({ error: 'Dispute not found' }, { status: 404 })
    }

    const booking = dispute.booking
    bookingId = booking.id
    if (booking.status !== 'DISPUTED') {
      return NextResponse.json({ error: `Booking is not in dispute (status ${booking.status})` }, { status: 409 })
    }

    if (dispute.status !== 'OPEN' && dispute.status !== 'UNDER_REVIEW') {
      return NextResponse.json({ error: 'Dispute has already been resolved' }, { status: 409 })
    }

    const actorType = getActorFromRole(admin.role)

    let targetStatus: 'REFUNDED' | 'COMPLETED'
    if (outcome === 'CUSTOMER') {
      targetStatus = 'REFUNDED'
    } else {
      targetStatus = 'COMPLETED'
    }

    const rule = findTransitionRule('DISPUTED', targetStatus, actorType)
    if (!rule) {
      return NextResponse.json({ error: `Transition DISPUTED -> ${targetStatus} not allowed for admin` }, { status: 409 })
    }

    const paidPayments = booking.payments.filter((p) => p.status === 'PAID')
    const totalRemaining = totalRemainingPesewas(paidPayments as unknown as DisputePayment[])

    const preview = computePreview({
      outcome,
      amount,
      percent,
      totalRemainingPesewas: totalRemaining,
    })
    const targetRefundPesewas = preview.refundToCustomerPesewas

    if (outcome === 'SPLIT' && amount !== undefined && toPesewas(amount) > totalRemaining) {
      return NextResponse.json({ error: 'amount exceeds refundable amount' }, { status: 400 })
    }

    const intent = {
      outcome,
      amount,
      percent,
      targetRefundPesewas,
      notes,
      claimToken,
      claimedAt: new Date().toISOString(),
    }

    // A claim row that already holds an intent and has sent money cannot be
    // re-opened with a different outcome, amount or percent - lock or not.
    const existingClaim = await getRefundClaim(bookingId)
    if (
      existingClaim &&
      existingClaim.intent !== null &&
      refundMoneySent(existingClaim.progress) &&
      refundIntentChanged(existingClaim.intent, { outcome, amount, percent })
    ) {
      return NextResponse.json(
        {
          error:
            'This dispute refund already has a different outcome, amount or percent and money was sent; it cannot be changed',
        },
        { status: 400 },
      )
    }

    const claim = await claimRefundBooking(bookingId, intent)
    if (!claim.claimed) {
      return NextResponse.json({ error: 'Dispute is already being resolved by another attempt' }, { status: 409 })
    }

    // Re-read current payment state after claiming.
    const claimedDispute = await getPrisma().bookingDispute.findUnique({
      where: { id },
      include: {
        booking: {
          include: {
            payments: {
              select: {
                id: true,
                status: true,
                amount: true,
                currency: true,
                paystackRef: true,
                refundedAmount: true,
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    })

    if (!claimedDispute) {
      await releaseRefundClaim(bookingId)
      return NextResponse.json({ error: 'Dispute not found after claim' }, { status: 404 })
    }

    const claimedBooking = claimedDispute.booking
    const paidPaymentsCurrent = claimedBooking.payments.filter((p) => p.status === 'PAID')

    const progress: RefundClaimProgress = emptyProgress(targetRefundPesewas)
    if (claim.existingProgress) {
      progress.refunds = claim.existingProgress.refunds
      progress.refundLeft = claim.existingProgress.refundLeft
      progress.complete = claim.existingProgress.complete
    }

    let refundLeft = progress.refundLeft
    if (refundLeft < 0) refundLeft = 0

    const refundResults: {
      paymentId: string
      amountPesewas: number
      online: boolean
      success: boolean
      error?: string
    }[] = [...progress.refunds]

    if (refundLeft > 0) {
      for (const entry of paidPaymentsCurrent) {
        if (refundLeft <= 0) break
        const remaining = paymentRemaining(entry.amount, entry.refundedAmount)
        if (remaining <= 0) continue
        const amountPesewas = Math.min(remaining, refundLeft)
        const online = !!entry.paystackRef
        const result = await refundBookingPayment(
          entry.id,
          amountPesewas,
          `Dispute resolved: ${outcome} - ${notes}`,
          undefined,
          !online
        )
        refundResults.push({
          paymentId: entry.id,
          amountPesewas,
          online,
          success: result.success,
          error: result.error,
        })
        if (result.success) {
          refundLeft -= amountPesewas
          progress.refundLeft -= amountPesewas
        }
        await updateRefundClaimProgress(bookingId, {
          refunds: refundResults,
          refundLeft,
          complete: refundLeft === 0,
        })
      }
    }

    const complete =
      refundLeft === 0 && (refundResults.length === 0 || refundResults.every((r) => r.success))

    if (!complete) {
      progress.complete = false
      await updateRefundClaimProgress(bookingId, progress)
      await releaseRefundClaim(bookingId)
      return NextResponse.json(
        {
          error: 'Refund incomplete; booking remains in dispute',
          refunded: targetRefundPesewas - refundLeft,
          target: targetRefundPesewas,
          refunds: refundResults,
        },
        { status: 409 }
      )
    }

    // Full target refunded: resolve booking and dispute, then clear the claim.
    const now = new Date()
    const updateData: Record<string, unknown> = {
      status: targetStatus,
    }
    if (targetStatus === 'COMPLETED' && !claimedBooking.completedAt) {
      updateData.completedAt = now
    }
    if (targetStatus === 'REFUNDED') {
      updateData.refundedAt = now
    }

    const updatedBooking = await getPrisma().booking.update({
      where: { id: claimedBooking.id },
      data: updateData,
      include: {
        customer: { select: { id: true, email: true } },
        vendor: { select: { id: true, email: true } },
      },
    })

    await getPrisma().bookingStatusHistory.create({
      data: {
        bookingId: claimedBooking.id,
        status: targetStatus,
        changedBy: admin.userId,
        actorType,
        notes: `Dispute resolved: ${outcome}. ${notes}`,
        metadata: {
          outcome,
          totalRefundPesewas: targetRefundPesewas,
          refunds: refundResults,
          disputeId: dispute.id,
        },
      },
    })

    await getPrisma().bookingDispute.update({
      where: { id },
      data: {
        status: outcome === 'CUSTOMER' ? 'RESOLVED_CUSTOMER' : outcome === 'VENDOR' ? 'RESOLVED_VENDOR' : 'RESOLVED_SPLIT',
        adminNotes: notes,
        resolution: outcome,
        resolvedAt: now,
        description: null,
      },
    })

    progress.complete = true
    await updateRefundClaimProgress(bookingId, progress)
    // keep the claim row as an audit record of money sent

    if (claimedBooking.customerId) {
      await createNotification(
        claimedBooking.customerId,
        NotificationType.DISPUTE_RESOLVED,
        'Dispute Resolved',
        `Your dispute for booking "${claimedBooking.id}" has been resolved: ${outcome}. ${notes}`
      )
    }
    if (claimedBooking.vendorId) {
      await createNotification(
        claimedBooking.vendorId,
        NotificationType.DISPUTE_RESOLVED,
        'Dispute Resolved',
        `The dispute for booking "${claimedBooking.id}" has been resolved: ${outcome}. ${notes}`
      )
    }

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'DISPUTE_RESOLVED',
      entityType: 'BOOKING',
      entityId: claimedBooking.id,
      beforeData: { status: booking.status, disputeStatus: dispute.status },
      afterData: { status: targetStatus, outcome, totalRefundPesewas: targetRefundPesewas, notes },
    })

    return NextResponse.json({
      message: 'Dispute resolved',
      disputeId: id,
      outcome,
      targetStatus,
      totalRefundPesewas: targetRefundPesewas,
      refunded: targetRefundPesewas,
      target: targetRefundPesewas,
      refunds: refundResults,
      booking: updatedBooking,
    })
  } catch (error) {
    if (bookingId) {
      await releaseRefundClaim(bookingId).catch(() => {
        // ignore
      })
    }
    logError('Dispute resolution failed', error)
    return NextResponse.json({ error: 'Failed to resolve dispute' }, { status: 500 })
  }
}
