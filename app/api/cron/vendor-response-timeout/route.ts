import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { getPrisma } from '@/lib/prisma'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { randomUUID } from 'crypto'
import { getVendorResponseHours } from '@/lib/feature-flags'
import {
  claimRefundBooking,
  releaseRefundClaim,
} from '@/lib/booking/refund-guard'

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

async function autoRefundBookingPayment(paymentId: string, paystackRef: string, amount: any) {
  const { createPaystackRefund } = await import('@/lib/paystack')
  const pesewas = Math.round(Number(amount) * 100)
  const refundResult = await createPaystackRefund(paystackRef, pesewas)
  return refundResult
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

      const refundClaim = await claimRefundBooking(booking.id, {
        outcome: 'VENDOR_TIMEOUT',
        reason: `Vendor did not respond within ${vendorResponseHours} hours`,
        claimToken: `refund-${booking.id}-${randomUUID()}`,
        claimedAt: new Date().toISOString(),
      })
      if (!refundClaim.claimed) {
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

      let allRefunded = true
      for (const payment of booking.payments) {
        if (payment.paystackRef) {
          const refundResult = await autoRefundBookingPayment(payment.id, payment.paystackRef, payment.amount)
          if (refundResult.success) {
            await getPrisma().bookingPayment.update({
              where: { id: payment.id },
              data: {
                status: 'REFUNDED',
                refundedAmount: payment.amount,
                paystackRefundRef: refundResult.refund?.id ? String(refundResult.refund.id) : undefined,
              },
            })
          } else {
            await getPrisma().bookingPayment.update({
              where: { id: payment.id },
              data: { status: 'FAILED' },
            })
            allRefunded = false
          }
        } else {
          await getPrisma().bookingPayment.update({
            where: { id: payment.id },
            data: { status: 'FAILED' },
          })
          allRefunded = false
        }
      }

      await getPrisma().booking.update({
        where: { id: booking.id },
        data: { status: 'REFUNDED', refundedAt: new Date() },
      })

      if (allRefunded) {
        // keep the claim row as an audit record of money sent
      } else {
        await releaseRefundClaim(booking.id)
      }

      if (booking.customerId) {
        await createNotification(
          booking.customerId,
          NotificationType.BOOKING_CANCELLED,
          'Booking Cancelled - Vendor Timeout',
          `Your booking for "${booking.slot.service.title}" was cancelled because the vendor did not respond within ${vendorResponseHours} hours. Your deposit has been refunded.`
        )
      }

      await createNotification(
        booking.vendorId,
        NotificationType.BOOKING_CANCELLED,
        'Booking Cancelled - Response Timeout',
        `A booking for your service "${booking.slot.service.title}" was cancelled because you did not respond within ${vendorResponseHours} hours. The customer's deposit has been refunded.`
      )

      timedOut++
    } catch (err) {
      console.error(`[Vendor Response Timeout] Failed for booking ${booking.id}:`, err)
      failed.push(booking.id)
    }
  }

  return NextResponse.json({ timedOut, skipped: skipped.length, failed: failed.length, failedBookingIds: failed })
}