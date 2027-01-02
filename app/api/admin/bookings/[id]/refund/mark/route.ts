import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { createAuditLog } from '@/lib/audit-log'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { logError } from '@/lib/logger'
import { getRefundClaim } from '@/lib/booking/refund-guard'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string }
}

function toPesewas(amount: number): number {
  return Math.round(amount * 100)
}

function requireMarkRefundedBody(body: unknown): {
  amount: number
  paystackReference: string
  paymentId: string
  confirm: boolean
  note: string
} | NextResponse {
  if (typeof body !== 'object' || body === null) {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const record = body as Record<string, unknown>
  const amount = typeof record.amount === 'number' ? record.amount : undefined
  const paystackReference = typeof record.paystackReference === 'string' ? record.paystackReference.trim() : ''
  const paymentId = typeof record.paymentId === 'string' ? record.paymentId.trim() : ''
  const confirm = record.confirm === true
  const note = typeof record.note === 'string' ? record.note.trim() : ''

  if (!amount || amount <= 0) {
    return NextResponse.json({ error: 'Amount must be greater than 0' }, { status: 400 })
  }
  if (!paystackReference && !paymentId) {
    return NextResponse.json({ error: 'A Paystack reference or payment id is required' }, { status: 400 })
  }
  if (!confirm) {
    return NextResponse.json({ error: 'Action not confirmed' }, { status: 400 })
  }
  if (!note) {
    return NextResponse.json({ error: 'A note is required' }, { status: 400 })
  }
  return { amount, paystackReference, paymentId, confirm, note }
}

/**
 * POST /api/admin/bookings/[id]/refund/mark
 *
 * Admin action: "Mark refunded". Attests that Paystack has refunded the
 * customer. Requires amount + Paystack reference + confirm. Compare-and-swap
 * on refundedAmount: only a payment whose current refundedAmount matches the
 * expected prior value is touched, so racing admins are safe. Never refunds
 * above paid. Same Paystack reference rejected. Audit logged. The booking
 * becomes REFUNDED only when nothing is owed.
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

  const preflight = requireMarkRefundedBody(body)
  if (preflight instanceof NextResponse) {
    return preflight
  }
  const { amount, paystackReference, paymentId, confirm, note } = preflight

  const amountPesewas = toPesewas(amount)

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, email: true } },
        vendor: { select: { id: true, email: true } },
        payments: {
          select: { id: true, status: true, amount: true, currency: true, refundedAmount: true, paystackRef: true, unapplied: true },
        },
        refundClaims: { select: { intent: true, progress: true } },
      },
    })

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    // Identify the target payment by paymentId when provided (for example an
    // unapplied duplicate charge), otherwise by Paystack reference, falling
    // back to the first applied PAID payment.
    let targetPayment: { id: string; status: string; amount: any; refundedAmount: any; paystackRef: string | null; unapplied: boolean | null | undefined } | undefined
    if (paymentId) {
      targetPayment = booking.payments.find((p) => p.id === paymentId && p.status === 'PAID')
    }
    if (!targetPayment && paystackReference) {
      targetPayment =
        booking.payments.find((p) => p.status === 'PAID' && p.paystackRef === paystackReference) ??
        booking.payments.find((p) => p.status === 'PAID' && !p.unapplied)
    }

    if (!targetPayment) {
      return NextResponse.json({ error: 'No paid payment found for this booking' }, { status: 409 })
    }

    const isUnappliedPayment = Boolean(targetPayment.unapplied)

    // Applied payments require a refund claim recording the amount due. An
    // unapplied payment is refunded on its own: no claim, no amount-due check.
    let amountDuePesewas = 0
    let existingProgress: Array<{
      reference: string
      amount: number
      admin: string
      time: string
    }> = []
    let totalRefundedPesewas = 0

    if (!isUnappliedPayment) {
      const claim = await getRefundClaim(id)
      if (!claim) {
        return NextResponse.json(
          { error: 'No refund claim found for this booking. Record the amount due first.' },
          { status: 409 }
        )
      }
      const intent = claim.intent as { amountDueGhs?: number; outcome?: string } | null
      amountDuePesewas = intent?.amountDueGhs ? Math.round(intent.amountDueGhs * 100) : 0
      existingProgress = Array.isArray(claim.progress) ? (claim.progress as any[]) : []
      const duplicate = existingProgress.find((e) => e.reference === paystackReference)
      if (duplicate) {
        return NextResponse.json(
          { error: 'This Paystack reference was already used for a refund on this booking' },
          { status: 409 }
        )
      }
      totalRefundedPesewas = existingProgress.reduce((sum, e) => sum + e.amount, 0)
    }

    // Unapplied payments cannot pay for this booking, so they are excluded
    // from the booking-level paid total.
    const appliedPaidPayments = booking.payments.filter((p) => p.status === 'PAID' && !p.unapplied)
    const totalPaidPesewas = appliedPaidPayments.reduce(
      (sum, p) => sum + toPesewas(Number(p.amount)),
      0
    )

    const now = new Date()

    let newTotalRefunded: number
    let nothingOwed: boolean
    let priorRefundedGhs: Prisma.Decimal

    if (isUnappliedPayment) {
      // An unapplied payment is refunded on its own: credit only that payment,
      // capped at its own remaining (amount - refundedAmount). Never consult the
      // booking-level amount due and never change the booking status.
      const paymentRemainingPesewas =
        toPesewas(Number(targetPayment.amount)) - toPesewas(Number(targetPayment.refundedAmount ?? 0))
      if (amountPesewas <= 0 || amountPesewas > paymentRemainingPesewas) {
        return NextResponse.json(
          {
            error: `Refund amount exceeds unapplied payment remaining (remaining GHS ${(paymentRemainingPesewas / 100).toFixed(2)})`,
          },
          { status: 400 }
        )
      }
      priorRefundedGhs = new Prisma.Decimal(toPesewas(Number(targetPayment.refundedAmount ?? 0)) / 100)
      newTotalRefunded = toPesewas(Number(targetPayment.refundedAmount ?? 0)) + amountPesewas
      nothingOwed = false
    } else {
      // Never refund above paid.
      if (totalRefundedPesewas + amountPesewas > totalPaidPesewas) {
        return NextResponse.json(
          { error: `Refund amount exceeds paid amount (paid GHS ${(totalPaidPesewas / 100).toFixed(2)}, already refunded GHS ${(totalRefundedPesewas / 100).toFixed(2)})` },
          { status: 400 }
        )
      }

      // Never exceed the amount due.
      if (amountDuePesewas > 0 && totalRefundedPesewas + amountPesewas > amountDuePesewas) {
        return NextResponse.json(
          { error: `Refund amount exceeds amount due (due GHS ${(amountDuePesewas / 100).toFixed(2)}, already refunded GHS ${(totalRefundedPesewas / 100).toFixed(2)})` },
          { status: 400 }
        )
      }
      priorRefundedGhs = new Prisma.Decimal(totalRefundedPesewas / 100)
      newTotalRefunded = totalRefundedPesewas + amountPesewas
      nothingOwed = amountDuePesewas > 0 && newTotalRefunded >= amountDuePesewas
    }

    const updatedBooking = await getPrisma().$transaction(async (tx) => {
      // An unapplied payment is credited on its own: no claim, no booking
      // status change, never touches the booking-level amount due.
      if (isUnappliedPayment) {
        await tx.bookingPayment.update({
          where: { id: targetPayment.id },
          data: {
            refundedAmount: { increment: new Prisma.Decimal(amountPesewas / 100) },
            updatedAt: now,
          },
        })
        return { updated: targetPayment, casFailed: false as const }
      }

      // Compare-and-swap: update refundedAmount only if it still equals the
      // expected prior value (priorRefundedGhs converted to GHS).
      const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        UPDATE "booking_payments"
        SET "refundedAmount" = "refundedAmount" + ${new Prisma.Decimal(amountPesewas / 100)},
            "updatedAt" = NOW()
        WHERE "id" = ${targetPayment.id}
          AND "bookingId" = ${id}
          AND "status" = 'PAID'::"PaymentStatus"
          AND "refundedAmount" = ${priorRefundedGhs}
        RETURNING "id"
      `)

      if (rows.length === 0) {
        // Another admin already marked this payment; CAS failed.
        return { updated: null, casFailed: true as const }
      }

      // Append the entry to the claim's progress.
      const newEntry = {
        reference: paystackReference,
        amount: amountPesewas,
        admin: admin.userId,
        time: now.toISOString(),
      }
      await tx.bookingRefundClaim.update({
        where: { bookingId: id },
        data: {
          progress: [...existingProgress, newEntry] as Prisma.InputJsonValue,
          updatedAt: now,
        },
      })

      let bookingUpdate: any = {
        ...(nothingOwed ? { status: 'REFUNDED', refundedAt: now } : {}),
      }

      const updated = await tx.booking.update({
        where: { id },
        data: bookingUpdate,
        include: {
          customer: { select: { id: true, email: true } },
          vendor: { select: { id: true, email: true } },
        },
      })

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: id,
          status: nothingOwed ? 'REFUNDED' : booking.status,
          changedBy: admin.userId,
          actorType: 'ADMIN',
          notes: `Mark refunded: ${note}`,
          metadata: {
            amount,
            paystackReference,
            totalRefundedGhs: newTotalRefunded / 100,
            amountDueGhs: amountDuePesewas / 100,
            nothingOwed,
          },
        },
      })

      return { updated, casFailed: false as const }
    })

    if (updatedBooking.casFailed) {
      return NextResponse.json(
        { error: 'The refund amount has already been updated by another action. Please reload and retry.' },
        { status: 409 }
      )
    }

    const refundedGhs =
      isUnappliedPayment
        ? (Number(targetPayment.refundedAmount ?? 0) + amountPesewas) / 100
        : newTotalRefunded / 100

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'PAYMENT_MARKED_REFUNDED',
      entityType: 'BOOKING',
      entityId: id,
      afterData: {
        paymentId: targetPayment.id,
        amount,
        paystackReference,
        note,
        totalRefundedGhs: refundedGhs,
        amountDueGhs: isUnappliedPayment ? 0 : amountDuePesewas / 100,
        bookingStatus: isUnappliedPayment ? undefined : updatedBooking.updated.status,
        nothingOwed: isUnappliedPayment ? false : nothingOwed,
      },
    })

    if (!isUnappliedPayment && booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.BOOKING_CANCELLED,
        'Refund Will Be Processed',
        `A refund of GHS ${(amountPesewas / 100).toFixed(2)} has been marked for your booking. It will be processed by the payment provider.`
      )
    }

    return NextResponse.json({
      message: 'Payment marked refunded',
      bookingId: id,
      paymentId: targetPayment.id,
      amount,
      paystackReference,
      totalRefundedGhs: refundedGhs,
      amountDueGhs: isUnappliedPayment ? 0 : amountDuePesewas / 100,
      bookingStatus: isUnappliedPayment ? booking.status : updatedBooking.updated.status,
      nothingOwed: isUnappliedPayment ? false : nothingOwed,
    })
  } catch (error) {
    logError('Mark refunded failed', error)
    return NextResponse.json({ error: 'Failed to mark refunded' }, { status: 500 })
  }
}
