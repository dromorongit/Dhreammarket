import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { claimRefundBooking, getRefundClaim } from '@/lib/booking/refund-guard'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { createAuditLog } from '@/lib/audit-log'
import { logError } from '@/lib/logger'
import { randomUUID } from 'crypto'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string }
}

function toPesewas(amount: number): number {
  return Math.round(amount * 100)
}

/**
 * POST /api/admin/bookings/[id]/refund
 *
 * Records the amount due for a booking refund. Refunds are manual at launch:
 * no Paystack call, no transition to REFUNDED here. The admin marks the refund
 * separately via POST /api/admin/bookings/[id]/refund/mark.
 *
 * Body: { reason: string, amount?: number }
 *   - reason: required
 *   - amount: optional, the amount due in GHS. If omitted, the full payable
 *     (paid and not yet refunded) is used.
 */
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

  if (!reason) {
    return NextResponse.json({ error: 'Reason is required' }, { status: 400 })
  }
  if (amount !== undefined && amount <= 0) {
    return NextResponse.json({ error: 'amount must be greater than 0' }, { status: 400 })
  }

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, email: true } },
        vendor: { select: { id: true, email: true } },
        payments: {
          select: { id: true, status: true, amount: true, currency: true, refundedAmount: true, unapplied: true, reference: true, paystackRef: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    })

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    const isAlreadyRefunded = booking.status === 'REFUNDED'

    // A claim row that already holds an intent and has money recorded cannot be
    // re-opened with a different amount.
    const existingClaim = await getRefundClaim(id)
    const existingIntent = existingClaim?.intent as { amountDueGhs?: number } | null
    if (
      existingClaim &&
      existingIntent !== null &&
      existingIntent.amountDueGhs !== undefined &&
      amount !== undefined &&
      Math.round(existingIntent.amountDueGhs * 100) !== toPesewas(amount)
    ) {
      return NextResponse.json(
        {
          error:
            'This refund already has a different amount recorded; it cannot be changed',
        },
        { status: 400 },
      )
    }

    // Unapplied payments (duplicate / late / wrong-amount charges) cannot pay
    // for this booking, so they are excluded from the payable amount.
    const paidPayments = booking.payments.filter((p) => p.status === 'PAID' && !p.unapplied)
    const totalPaidPesewas = paidPayments.reduce(
      (sum, p) => sum + toPesewas(Number(p.amount)),
      0
    )
    const totalRefundedPesewas = paidPayments.reduce(
      (sum, p) => sum + toPesewas(Number(p.refundedAmount ?? 0)),
      0
    )

    // Unapplied payments (duplicate / late / wrong-amount) are listed
    // separately on the admin refunds screen: their own amount minus whatever
    // has already been refunded against them.
    const unappliedPayments = booking.payments
      .filter((p) => p.status === 'PAID' && p.unapplied)
      .map((p) => ({
        id: p.id,
        reference: p.reference,
        paystackRef: p.paystackRef,
        amountGhs: Number(p.amount),
        refundedAmountGhs: Number(p.refundedAmount ?? 0),
        remainingGhs: Number(p.amount) - Number(p.refundedAmount ?? 0),
      }))
    const payablePesewas = totalPaidPesewas - totalRefundedPesewas

    // Amount due is the total target. If the admin supplies an amount it
    // overrides the policy-computed payable. Can't go below what's already
    // refunded.
    let amountDuePesewas: number
    if (amount !== undefined) {
      amountDuePesewas = toPesewas(amount)
      if (amountDuePesewas > payablePesewas) {
        return NextResponse.json(
          { error: `Amount exceeds payable amount (payable GHS ${(payablePesewas / 100).toFixed(2)})` },
          { status: 400 },
        )
      }
    } else {
      amountDuePesewas = payablePesewas
    }
    amountDuePesewas = Math.max(amountDuePesewas, totalRefundedPesewas)

    if (isAlreadyRefunded && amountDuePesewas <= totalRefundedPesewas) {
      return NextResponse.json(
        { error: 'Nothing owed on this already-refunded booking' },
        { status: 409 }
      )
    }

    const claimToken = `refund-${id}-${randomUUID()}`
    const intent = {
      outcome: 'REFUND',
      amountDueGhs: amountDuePesewas / 100,
      reason,
      claimToken,
      claimedAt: new Date().toISOString(),
    }

    const claim = await claimRefundBooking(id, intent)
    if (!claim.claimed) {
      return NextResponse.json(
        { error: 'Refund is already being processed for this booking' },
        { status: 409 },
      )
    }

    const amountDueGhs = amountDuePesewas / 100

    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.BOOKING_CANCELLED,
        'Refund Will Be Processed',
        `A refund of GHS ${amountDueGhs.toFixed(2)} has been recorded for your booking "${booking.id}". Reason: ${reason}. It will be processed by an admin.`
      )
    }
    if (booking.vendorId) {
      await createNotification(
        booking.vendorId,
        NotificationType.BOOKING_CANCELLED,
        'Refund Will Be Processed',
        `A refund of GHS ${amountDueGhs.toFixed(2)} has been recorded for booking "${booking.id}". Reason: ${reason}.`
      )
    }

    await createNotification(
      'system',
      NotificationType.SYSTEM_ALERT,
      'Refund Due',
      `Booking ${id}: GHS ${amountDueGhs.toFixed(2)} admin refund due (${reason}).`
    )

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'ORDER_REFUNDED',
      entityType: 'BOOKING',
      entityId: booking.id,
      afterData: {
        reason,
        amountDueGhs,
        currency: booking.currency,
        status: booking.status,
      },
    })

    return NextResponse.json({
      message: 'Refund due recorded',
      bookingId: booking.id,
      reason,
      amountDueGhs,
      amountDuePesewas,
      payableGhs: payablePesewas / 100,
      alreadyRefundedGhs: totalRefundedPesewas / 100,
      bookingStatus: booking.status,
      unappliedPayments,
    })
  } catch (error) {
    logError('Admin refund due failed', error)
    return NextResponse.json({ error: 'Failed to record refund due' }, { status: 500 })
  }
}
