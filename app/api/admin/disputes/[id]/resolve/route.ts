import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { findTransitionRule, getActorFromRole } from '@/lib/booking/state-machine'
import { refundBookingPayment } from '@/lib/booking/payments'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { createAuditLog } from '@/lib/audit-log'
import { logError } from '@/lib/logger'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string }
}

type DisputeOutcome = 'CUSTOMER' | 'VENDOR' | 'SPLIT'

function toPesewas(amount: number): number {
  return Math.round(amount * 100)
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const rateLimitCheck = rateLimit('admin-orders')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  try {
    const admin = await requireAdmin()
    if (admin instanceof NextResponse) {
      return admin
    }

    const { id } = await params
    let body: Record<string, unknown>
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const outcome = body.outcome
    const notes = typeof body.notes === 'string' ? body.notes.trim() : undefined
    const amount = typeof body.amount === 'number' ? body.amount : undefined
    const percent = typeof body.percent === 'number' ? body.percent : undefined

    if (!outcome || !['CUSTOMER', 'VENDOR', 'SPLIT'].includes(outcome as DisputeOutcome)) {
      return NextResponse.json({ error: 'Valid outcome is required' }, { status: 400 })
    }
    if (!notes) {
      return NextResponse.json({ error: 'Notes are required' }, { status: 400 })
    }
    if (outcome === 'SPLIT' && amount === undefined && percent === undefined) {
      return NextResponse.json({ error: 'amount or percent is required for a split outcome' }, { status: 400 })
    }
    if (percent !== undefined && (percent < 0 || percent > 100)) {
      return NextResponse.json({ error: 'percent must be between 0 and 100' }, { status: 400 })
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
    if (booking.status !== 'DISPUTED') {
      return NextResponse.json({ error: `Booking is not in dispute (status ${booking.status})` }, { status: 409 })
    }

    const actorType = getActorFromRole(admin.role)

    let targetStatus: 'REFUNDED' | 'COMPLETED'
    let totalRefundPesewas = 0

    if (outcome === 'CUSTOMER') {
      targetStatus = 'REFUNDED'
    } else {
      targetStatus = 'COMPLETED'
    }

    const rule = findTransitionRule('DISPUTED', targetStatus, actorType)
    if (!rule) {
      return NextResponse.json({ error: `Transition DISPUTED -> ${targetStatus} not allowed for admin` }, { status: 409 })
    }

    // Compute the refund amount for CUSTOMER (full) and SPLIT outcomes. Online payments
    // go through Paystack via refundBookingPayment; offline payments are recorded only.
    const paidPayments = booking.payments.filter((p) => p.status === 'PAID')
    const remainingByPayment = paidPayments.map((p) => {
      const paid = Math.round(Number(p.amount) * 100)
      const already = Math.round(Number(p.refundedAmount ?? 0) * 100)
      return { payment: p, remaining: paid - already }
    })

    if (outcome === 'CUSTOMER') {
      totalRefundPesewas = remainingByPayment.reduce((sum, entry) => sum + entry.remaining, 0)
    } else if (outcome === 'SPLIT') {
      const totalRemaining = remainingByPayment.reduce((sum, entry) => sum + entry.remaining, 0)
      if (percent !== undefined) {
        totalRefundPesewas = Math.round((totalRemaining * percent) / 100)
      } else {
        totalRefundPesewas = toPesewas(amount as number)
      }
      totalRefundPesewas = Math.min(totalRefundPesewas, totalRemaining)
      if (totalRefundPesewas < 0) totalRefundPesewas = 0
    }

    // Apply refunds, distributing across paid payments until the total is met.
    let refundLeft = totalRefundPesewas
    const refundResults: { paymentId: string; amountPesewas: number; online: boolean; success: boolean; error?: string }[] = []

    for (const entry of remainingByPayment) {
      if (refundLeft <= 0) break
      const amountPesewas = Math.min(entry.remaining, refundLeft)
      const online = !!entry.payment.paystackRef
      const result = await refundBookingPayment(
        entry.payment.id,
        amountPesewas,
        `Dispute resolved: ${outcome} - ${notes}`,
        undefined,
        !online
      )
      refundResults.push({
        paymentId: entry.payment.id,
        amountPesewas,
        online,
        success: result.success,
        error: result.error,
      })
      if (result.success) {
        refundLeft -= amountPesewas
      }
    }

    // Persist the booking status transition and resolution.
    const now = new Date()
    const updateData: Record<string, unknown> = {
      status: targetStatus,
      adminNotes: notes,
      resolution: outcome,
      resolvedAt: now,
    }
    if (targetStatus === 'COMPLETED' && !booking.completedAt) {
      updateData.completedAt = now
    }
    if (targetStatus === 'REFUNDED') {
      updateData.refundedAt = now
    }

    const updatedBooking = await getPrisma().booking.update({
      where: { id: booking.id },
      data: updateData,
      include: {
        customer: { select: { id: true, email: true } },
        vendor: { select: { id: true, email: true } },
      },
    })

    await getPrisma().bookingStatusHistory.create({
      data: {
        bookingId: booking.id,
        status: targetStatus,
        changedBy: admin.userId,
        actorType,
        notes: `Dispute resolved: ${outcome}. ${notes}`,
        metadata: {
          outcome,
          totalRefundPesewas,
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
      },
    })

    // Notify both parties.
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

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'DISPUTE_RESOLVED',
      entityType: 'BOOKING',
      entityId: booking.id,
      beforeData: { status: booking.status, disputeStatus: dispute.status },
      afterData: { status: targetStatus, outcome, totalRefundPesewas, notes },
    })

    return NextResponse.json({
      message: 'Dispute resolved',
      disputeId: id,
      outcome,
      targetStatus,
      totalRefundPesewas,
      refunds: refundResults,
      booking: updatedBooking,
    })
  } catch (error) {
    logError('Dispute resolution failed', error)
    return NextResponse.json({ error: 'Failed to resolve dispute' }, { status: 500 })
  }
}
