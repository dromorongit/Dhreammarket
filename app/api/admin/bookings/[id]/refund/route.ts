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

    const reason = typeof body.reason === 'string' ? body.reason.trim() : undefined
    const amount = typeof body.amount === 'number' ? body.amount : undefined
    const paymentId = typeof body.paymentId === 'string' ? body.paymentId : undefined

    if (!reason) {
      return NextResponse.json({ error: 'Reason is required' }, { status: 400 })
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
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    })

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    const actorType = getActorFromRole(admin.role)

    const targetPayments = paymentId
      ? booking.payments.filter((p) => p.id === paymentId)
      : booking.payments.filter((p) => p.status === 'PAID')

    if (targetPayments.length === 0) {
      return NextResponse.json({ error: 'No payable payments found for this booking' }, { status: 409 })
    }

    const refundResults: { paymentId: string; amountPesewas: number; online: boolean; success: boolean; error?: string }[] = []

    for (const payment of targetPayments) {
      const paidPesewas = Math.round(Number(payment.amount) * 100)
      const alreadyRefundedPesewas = Math.round(Number(payment.refundedAmount ?? 0) * 100)
      const remainingPesewas = paidPesewas - alreadyRefundedPesewas
      if (remainingPesewas <= 0) continue

      const amountPesewas = amount === undefined ? remainingPesewas : Math.min(toPesewas(amount), remainingPesewas)
      if (amountPesewas <= 0) continue

      const online = !!payment.paystackRef
      const result = await refundBookingPayment(
        payment.id,
        amountPesewas,
        `Admin manual refund: ${reason}`,
        undefined,
        !online
      )

      refundResults.push({ paymentId: payment.id, amountPesewas, online, success: result.success, error: result.error })
    }

    const succeeded = refundResults.filter((r) => r.success)
    if (succeeded.length === 0) {
      return NextResponse.json({ error: 'No refunds could be processed' }, { status: 409 })
    }

    // Transition the booking to REFUNDED when the state machine allows it for an admin.
    let updatedBooking: any = null
    const rule = findTransitionRule(booking.status as any, 'REFUNDED', actorType)
    if (rule) {
      const res = await getPrisma().booking.update({
        where: { id: booking.id },
        data: { status: 'REFUNDED', refundedAt: new Date() },
        include: { customer: { select: { id: true, email: true } }, vendor: { select: { id: true, email: true } } },
      })
      updatedBooking = res

      await getPrisma().bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          status: 'REFUNDED',
          changedBy: admin.userId,
          actorType,
          notes: `Admin manual refund: ${reason}`,
          metadata: { reason, refunds: refundResults },
        },
      })
    }

    // Notify both parties.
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
      afterData: { reason, refunds: refundResults, bookingStatus: updatedBooking?.status ?? booking.status },
    })

    return NextResponse.json({
      message: 'Manual refund processed',
      bookingId: booking.id,
      reason,
      refunds: refundResults,
      booking: updatedBooking,
    })
  } catch (error) {
    logError('Admin manual refund failed', error)
    return NextResponse.json({ error: 'Failed to process refund' }, { status: 500 })
  }
}
