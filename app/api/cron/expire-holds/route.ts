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
      payments: { none: { status: 'PAID' } },
    },
    include: {
      slot: { select: { id: true, service: { select: { title: true } } } },
      customer: { select: { id: true } },
      vendor: { select: { id: true } },
      payments: { where: { status: 'PENDING' }, select: { id: true, reference: true, paystackRef: true } },
    },
    take: 100,
  })

  let expired = 0
  const skipped: string[] = []
  const failed: string[] = []

  for (const booking of expiredBookings) {
    try {
      const claimResult = await getPrisma().booking.updateMany({
        where: {
          id: booking.id,
          status: 'PENDING',
        },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancellationReason: `Hold expired after ${HOLD_TTL_MINUTES} minutes without payment`,
        },
      })

      if (claimResult.count === 0) {
        skipped.push(booking.id)
        continue
      }

      await getPrisma().bookingSlot.update({
        where: { id: booking.slotId },
        data: {
          bookedCount: { decrement: booking.quantity },
          status: 'AVAILABLE',
        },
      })

      for (const payment of booking.payments) {
        await getPrisma().bookingPayment.update({
          where: { id: payment.id },
          data: {
            status: 'FAILED',
          },
        })
      }

      if (booking.customerId) {
        await createNotification(
          booking.customerId,
          NotificationType.BOOKING_CANCELLED,
          'Booking Expired',
          `Your booking for "${booking.slot.service.title}" has expired because payment was not completed within ${HOLD_TTL_MINUTES} minutes.`
        )
      }

      await createNotification(
        booking.vendorId,
        NotificationType.BOOKING_CANCELLED,
        'Booking Expired',
        `A booking for your service "${booking.slot.service.title}" has expired due to non-payment.`
      )

      expired++
    } catch (err) {
      console.error(`[Expire Holds] Failed for booking ${booking.id}:`, err)
      failed.push(booking.id)
    }
  }

  return NextResponse.json({ expired, skipped: skipped.length, failed: failed.length, failedBookingIds: failed })
}
