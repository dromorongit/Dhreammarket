import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { randomUUID } from 'crypto'
import { getVendorResponseHours } from '@/lib/feature-flags'
import { writeStatusHistory } from '@/lib/booking/bookings'
import { ActorTypeValue } from '@/lib/booking/state-machine'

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
        service: { bookingMode: 'REQUEST' },
        payments: {
          some: { status: 'PAID', unapplied: false, paidAt: { lt: cutoff } },
        },
      },
      include: {
        slot: { select: { id: true, service: { select: { title: true } } } },
        customer: { select: { id: true } },
        vendor: { select: { id: true } },
        payments: {
          where: {
            status: 'PAID',
            type: { in: ['DEPOSIT', 'BALANCE'] },
            unapplied: false,
          },
          select: { id: true, status: true, type: true, reference: true, paystackRef: true, amount: true, currency: true, unapplied: true, paidAt: true },
        },
        service: { select: { bookingMode: true } },
      },
      take: 100,
    })

    let timedOut = 0
    const skipped: string[] = []
    const failed: string[] = []

    for (const booking of pendingBookings) {
      try {
        // One transaction: cancel, release the slot, and record the refund
        // claim. If the process crashes midway, nothing is left half-done.
        const claimResult = await getPrisma().$transaction(async (tx) => {
          const cancelResult = await tx.booking.updateMany({
            where: { id: booking.id, status: 'PENDING' },
            data: {
              status: 'CANCELLED',
              cancelledAt: new Date(),
              cancellationReason: `Cancelled by vendor: did not respond within ${vendorResponseHours} hours`,
            },
          })

          if (cancelResult.count === 0) {
            return { skipped: true }
          }

          // Record that the vendor cancelled (timeout) so payouts treat it as a
          // vendor cancellation and pay the vendor nothing, not a customer cancel.
          await writeStatusHistory(
            tx,
            booking.id,
            'PENDING',
            'CANCELLED',
            booking.vendorId,
            'VENDOR' as ActorTypeValue,
            `Vendor did not respond within ${vendorResponseHours} hours`
          )

          await tx.bookingSlot.update({
            where: { id: booking.slotId },
            data: {
              bookedCount: { decrement: booking.quantity },
              status: 'AVAILABLE',
            },
          })

          // Count only applied PAID payments (exclude unapplied duplicates).
          // DB money is GHS (cedis), not pesewas: do not divide by 100. A booking
          // can carry a DEPOSIT and/or a BALANCE payment; both are customer money
          // that must be refunded on a vendor timeout.
          const appliedPayments = booking.payments.filter(
            (p) => p.status === 'PAID' && !p.unapplied && (p.type === 'DEPOSIT' || p.type === 'BALANCE')
          )
          const amountDueGhs = appliedPayments.reduce((sum, p) => sum + Number(p.amount), 0)

          const refundClaim = await tx.bookingRefundClaim.create({
            data: {
              bookingId: booking.id,
              claimToken: `refund-${booking.id}-${randomUUID()}`,
              claimedAt: new Date().toISOString(),
              intent: {
                outcome: 'VENDOR_TIMEOUT',
                amountDueGhs,
                reason: `Vendor did not respond within ${vendorResponseHours} hours`,
              } as unknown as Prisma.InputJsonValue,
              progress: {} as unknown as Prisma.InputJsonValue,
            },
          })

          return { cancelled: true, refundClaim, amountDueGhs }
        })

        if (claimResult.skipped) {
          skipped.push(booking.id)
          continue
        }

        const { refundClaim, amountDueGhs } = claimResult
        if (!refundClaim) {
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
