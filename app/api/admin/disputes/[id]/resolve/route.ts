import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { claimRefundBooking, getRefundClaim } from '@/lib/booking/refund-guard'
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
                unapplied: true,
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

    // A claim row that already holds an intent and has money recorded cannot be
    // re-opened with a different outcome, amount or percent.
    const existingClaim = await getRefundClaim(bookingId)
    const existingIntent = existingClaim?.intent as { outcome?: string; amountDueGhs?: number; amount?: number; percent?: number } | null
    if (
      existingClaim &&
      existingIntent !== null &&
      existingIntent.amountDueGhs !== undefined &&
      (
        existingIntent.outcome !== outcome ||
        (amount !== undefined && Math.round(existingIntent.amountDueGhs * 100) !== toPesewas(amount)) ||
        (percent !== undefined && existingIntent.percent !== percent)
      )
    ) {
      return NextResponse.json(
        {
          error:
            'This dispute refund already has a different outcome, amount or percent recorded; it cannot be changed',
        },
        { status: 400 },
      )
    }

    const paidPayments = booking.payments.filter((p) => p.status === 'PAID' && !p.unapplied) as unknown as DisputePayment[]
    const totalRemaining = totalRemainingPesewas(paidPayments)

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
      amountDueGhs: targetRefundPesewas / 100,
      amount,
      percent,
      notes,
      claimToken,
      claimedAt: new Date().toISOString(),
    }

    const claim = await claimRefundBooking(bookingId, intent)
    if (!claim.claimed) {
      return NextResponse.json({ error: 'Dispute is already being resolved by another attempt' }, { status: 409 })
    }

    const actorType = 'ADMIN'
    const now = new Date()

    // Determine target booking status:
    // - CUSTOMER: stays DISPUTED until admin marks refunded (then REFUNDED)
    // - SPLIT: COMPLETED, stays COMPLETED
    // - VENDOR: COMPLETED
    let targetStatus: 'DISPUTED' | 'COMPLETED'
    if (outcome === 'CUSTOMER') {
      targetStatus = 'DISPUTED'
    } else {
      targetStatus = 'COMPLETED'
    }

    const bookingIdNonNull = bookingId as string

    const updateData: Record<string, unknown> = {
      status: targetStatus,
    }
    if (targetStatus === 'COMPLETED' && !booking.completedAt) {
      updateData.completedAt = now
    }

    const disputeStatus =
      outcome === 'CUSTOMER' ? 'RESOLVED_CUSTOMER'
        : outcome === 'VENDOR' ? 'RESOLVED_VENDOR'
        : 'RESOLVED_SPLIT'

    const updatedBooking = await getPrisma().$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id: bookingIdNonNull },
        data: updateData,
        include: {
          customer: { select: { id: true, email: true } },
          vendor: { select: { id: true, email: true } },
        },
      })

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: bookingIdNonNull,
          status: targetStatus,
          changedBy: admin.userId,
          actorType,
          notes: `Dispute resolved: ${outcome}. ${notes}`,
          metadata: {
            outcome,
            totalRefundPesewas: targetRefundPesewas,
            disputeId: dispute.id,
          },
        },
      })

      await tx.bookingDispute.update({
        where: { id },
        data: {
          status: disputeStatus,
          adminNotes: notes ?? null,
          resolution: outcome,
          resolvedAt: now,
          description: null,
        },
      })

      return updated
    })

    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.DISPUTE_RESOLVED,
        'Dispute Resolved',
        `Your dispute for booking "${booking.id}" has been resolved: ${outcome}. ${notes}`
      )
    }
    if (booking.vendorId) {
      await createNotification(
        booking.vendorId,
        NotificationType.DISPUTE_RESOLVED,
        'Dispute Resolved',
        `The dispute for booking "${booking.id}" has been resolved: ${outcome}. ${notes}`
      )
    }

    await createNotification(
      'system',
      NotificationType.SYSTEM_ALERT,
      'Refund Due',
      `Booking ${booking.id}: GHS ${(targetRefundPesewas / 100).toFixed(2)} refund due for dispute ${outcome}.`
    )

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'DISPUTE_RESOLVED',
      entityType: 'BOOKING',
      entityId: bookingId,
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
      booking: updatedBooking,
    })
  } catch (error) {
    if (bookingId) {
      // no claim release needed: claim row is kept as audit record
    }
    logError('Dispute resolution failed', error)
    return NextResponse.json({ error: 'Failed to resolve dispute' }, { status: 500 })
  }
}
