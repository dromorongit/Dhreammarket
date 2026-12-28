import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { getPrisma } from '@/lib/prisma'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { randomUUID } from 'crypto'
import { getVendorResponseHours } from '@/lib/feature-flags'
import { claimRefundBooking } from '@/lib/booking/refund-guard'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function safeEqual(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a)
    const bufB = Buffer.from(b)
    if (bufA.length !== bufB.length) return false
    return crypto.timingSafeEqual(bufA, bufB)
  } catch {
    return false
  }
}

export async function POST(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret) {
    console.error('[Vendor Response Timeout] CRON_SECRET is not set')
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
  }

  const authHeader = request.headers.get('authorization') || ''
  const token = authHeader.replace('Bearer ', '').trim()
  if (!safeEqual(token, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const vendorResponseHours = getVendorResponseHours()
  const cutoff = new Date(Date.now() - vendorResponseHours * 60 * 60 * 1000)

  const pendingBookings = await getPrisma().booking.findMany({
    where: {
      status: 'PENDING',
      createdAt: { lt: cutoff },
      service: { bookingMode: 'REQUEST' },
      payments: { some: { status: 'PAID' } },
    },
    include: {
      slot: { select: { id: true, service: { select: { title: true } } } },
      customer: { select: { id: true } },
      vendor: { select: { id: true } },
      payments: { where: { status: 'PAID', type: 'DEPOSIT' }, select: { id: true, reference: true, paystackRef: true, amount: true, currency: true } },
      service: { select: { bookingMode: true } },
    },
    take: 100,
  })

  let timedOut = 0
  const skipped: string[] = []
  const failed: string[] = []

  for (const booking of pendingBookings) {
    try {
      const claimResult = await getPrisma().booking.updateMany({
        where: {
          id: booking.id,
          status: 'PENDING',
        },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancellationReason: `Vendor did not respond within ${vendorResponseHours} hours`,
        },
      })

      if (claimResult.count === 0) {
        skipped.push(booking.id)
        continue
      }

      // Release the future slot so nobody can accept it later.
      await getPrisma().bookingSlot.update({
        where: { id: booking.slotId },
        data: {
          bookedCount: { decrement: booking.quantity },
          status: 'AVAILABLE',
        },
      })

      // Record the amount due in the refund claim intent. Refunds are manual at
      // launch: no Paystack call. The booking stays CANCELLED; an admin marks
      // the refund separately via the mark-refunded endpoint.
      const payable = booking.payments.reduce(
        (sum, p) => sum + Number(p.amount),
        0
      )
      const amountDueGhs = payable / 100

      const refundClaim = await claimRefundBooking(booking.id, {
        outcome: 'VENDOR_TIMEOUT',
        amountDueGhs,
        reason: `Vendor did not respond within ${vendorResponseHours} hours`,
        claimToken: `refund-${booking.id}-${randomUUID()}`,
        claimedAt: new Date().toISOString(),
      })
      if (!refundClaim.claimed) {
        skipped.push(booking.id)
        continue
      }

      if (booking.customerId) {
        await createNotification(
          booking.customerId,
          NotificationType.BOOKING_CANCELLED,
          'Booking Cancelled - Vendor Timeout',
          `Your booking for "${booking.slot.service.title}" was cancelled because the vendor did not respond within ${vendorResponseHours} hours. A refund of GHS ${amountDueGhs.toFixed(2)} is due and will be processed.`
        )
      }

      await createNotification(
        booking.vendorId,
        NotificationType.BOOKING_CANCELLED,
        'Booking Cancelled - Response Timeout',
        `A booking for your service "${booking.slot.service.title}" was cancelled because you did not respond within ${vendorResponseHours} hours. A refund of GHS ${amountDueGhs.toFixed(2)} is due and will be processed.`
      )

      await createNotification(
        'system',
        NotificationType.SYSTEM_ALERT,
        'Refund Due',
        `Booking ${booking.id}: GHS ${amountDueGhs.toFixed(2)} refund due for vendor timeout.`
      )

      timedOut++
    } catch (err) {
      console.error(`[Vendor Response Timeout] Failed for booking ${booking.id}:`, err)
      failed.push(booking.id)
    }
  }

  return NextResponse.json({ timedOut, skipped: skipped.length, failed: failed.length, failedBookingIds: failed })
}
