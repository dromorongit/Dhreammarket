import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { getPrisma } from '@/lib/prisma'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const HOLD_TTL_MINUTES = 15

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
    console.error('[Expire Holds] CRON_SECRET is not set')
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
  }

  const authHeader = request.headers.get('authorization') || ''
  const token = authHeader.replace('Bearer ', '').trim()
  if (!safeEqual(token, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const cutoff = new Date(Date.now() - HOLD_TTL_MINUTES * 60 * 1000)

  const expiredBookings = await getPrisma().booking.findMany({
    where: {
      status: 'PENDING',
      createdAt: { lt: cutoff },
      payments: { none: { status: 'PAID', unapplied: false } },
    },
    include: {
      slot: { select: { id: true, service: { select: { title: true } } } },
      customer: { select: { id: true } },
      vendor: { select: { id: true } },
      payments: { where: { status: 'PENDING' }, select: { id: true, status: true, reference: true, paystackRef: true } },
    },
    take: 100,
  })

  let expired = 0
  const skipped: string[] = []
  const failed: string[] = []

  for (const booking of expiredBookings) {
    try {
      const result = await getPrisma().$transaction(async (tx) => {
        // Cancel only if still PENDING with no PAID payment. Re-check inside
        // the transaction so a payment that turned PAID after the outer query
        // is not cancelled or had its PAID payment overwritten with FAILED.
        const claimResult = await tx.booking.updateMany({
          where: {
            id: booking.id,
            status: 'PENDING',
            // Cancel only if there is no applied PAID payment: a PAID payment
            // flagged unapplied (duplicate / wrong amount) cannot pay for the
            // booking, so it must not block hold-expiry cancellation.
            payments: { none: { status: 'PAID', unapplied: false } },
          },
          data: {
            status: 'CANCELLED',
            cancelledAt: new Date(),
            cancellationReason: `Hold expired after ${HOLD_TTL_MINUTES} minutes without payment`,
          },
        })

        if (claimResult.count === 0) {
          return { skipped: true }
        }

        await tx.bookingSlot.update({
          where: { id: booking.slotId },
          data: {
            bookedCount: { decrement: booking.quantity },
            status: 'AVAILABLE',
          },
        })

        // Fail only payments still PENDING (re-checked atomically in DB).
        await tx.bookingPayment.updateMany({
          where: { bookingId: booking.id, status: 'PENDING' },
          data: { status: 'FAILED' },
        })

        return { cancelled: true, booking }
      })

      if (result.skipped) {
        skipped.push(booking.id)
        continue
      }

      const expiredBooking = result.booking
      if (!expiredBooking) {
        continue
      }
      if (expiredBooking.customerId) {
        await createNotification(
          expiredBooking.customerId,
          NotificationType.BOOKING_CANCELLED,
          'Booking Expired',
          `Your booking for "${expiredBooking.slot.service.title}" has expired because payment was not completed within ${HOLD_TTL_MINUTES} minutes.`
        )
      }

      await createNotification(
        expiredBooking.vendorId,
        NotificationType.BOOKING_CANCELLED,
        'Booking Expired',
        `A booking for your service "${expiredBooking.slot.service.title}" has expired due to non-payment.`
      )

      expired++
    } catch (err) {
      console.error(`[Expire Holds] Failed for booking ${booking.id}:`, err)
      failed.push(booking.id)
    }
  }

  return NextResponse.json({ expired, skipped: skipped.length, failed: failed.length, failedBookingIds: failed })
}
