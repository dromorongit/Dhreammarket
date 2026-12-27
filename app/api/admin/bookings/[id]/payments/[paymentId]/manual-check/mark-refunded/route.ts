import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { PAYSTACK_REFUND_MANUAL_CHECK } from '@/lib/booking/payments'
import { createAuditLog } from '@/lib/audit-log'
import { logError } from '@/lib/logger'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string; paymentId: string }
}

function requireNoteAndConfirm(body: unknown): { note: string } | NextResponse {
  let note: string | undefined
  let confirm = false
  if (typeof body === 'object' && body !== null) {
    const record = body as Record<string, unknown>
    if (typeof record.note === 'string') {
      note = record.note.trim()
    }
    if (record.confirm === true) {
      confirm = true
    }
  }
  if (!note) {
    return NextResponse.json({ error: 'A note is required' }, { status: 400 })
  }
  if (!confirm) {
    return NextResponse.json({ error: 'Action not confirmed' }, { status: 400 })
  }
  return { note }
}

/**
 * POST /api/admin/bookings/[id]/payments/[paymentId]/manual-check/mark-refunded
 *
 * Admin action: "Paystack shows refunded".
 *
 * Marks a manual-check payment as refunded and corrects the booking status to
 * REFUNDED. No Paystack call is made - the admin is attesting that Paystack
 * already refunded the transaction.
 *
 * Compare-and-swap: only a payment still flagged for a manual check (and still
 * PAID) is touched, so clicking twice or racing with another admin is safe - a
 * second call finds nothing to update and reports it as already resolved.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  const rateLimitCheck = rateLimit('admin-orders')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  let id: string
  let paymentId: string
  try {
    ;({ id, paymentId } = await params)
  } catch {
    return NextResponse.json({ error: 'Invalid booking or payment id' }, { status: 400 })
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

  const preflight = requireNoteAndConfirm(body)
  if (preflight instanceof NextResponse) {
    return preflight
  }
  const { note } = preflight

  const prisma = getPrisma()

  const payment = await prisma.bookingPayment.findUnique({
    where: { id: paymentId },
    select: { id: true, bookingId: true, status: true, paystackRefundRef: true },
  })

  if (!payment || payment.bookingId !== id) {
    return NextResponse.json({ error: 'Payment not found for this booking' }, { status: 404 })
  }

  // Compare-and-swap: only act on a payment still flagged for a manual check.
  const updated = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      UPDATE "booking_payments"
      SET "status" = 'REFUNDED'::"PaymentStatus",
          "paystackRefundRef" = NULL,
          "refundPendingAmount" = 0,
          "updatedAt" = NOW()
      WHERE "id" = ${paymentId}
        AND "bookingId" = ${id}
        AND "status" = 'PAID'::"PaymentStatus"
        AND "paystackRefundRef" = ${PAYSTACK_REFUND_MANUAL_CHECK}
      RETURNING "id"
    `)
    return rows.length
  })

  if (updated === 0) {
    // Already resolved (by this admin or another). Idempotent.
    return NextResponse.json(
      { message: 'Already resolved', paymentId, alreadyResolved: true },
      { status: 200 }
    )
  }

  // Correct the booking status to match the now-refunded payment.
  await prisma.booking.update({
    where: { id },
    data: { status: 'REFUNDED', refundedAt: new Date() },
  })

  await createAuditLog({
    userId: admin.userId,
    userRole: admin.role,
    action: 'PAYMENT_MARKED_REFUNDED',
    entityType: 'BOOKING',
    entityId: id,
    afterData: {
      paymentId,
      action: 'MARK_REFUNDED',
      note,
      bookingStatus: 'REFUNDED',
      paystackRefundRef: null,
    },
  })

  return NextResponse.json({
    message: 'Payment marked refunded',
    bookingId: id,
    paymentId,
    alreadyResolved: false,
  })
}
