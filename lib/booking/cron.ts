import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { randomUUID } from 'crypto'
import { getVendorResponseHours } from '@/lib/feature-flags'
import { writeStatusHistory } from './bookings'
import { ActorTypeValue } from './state-machine'
import { sendBookingReminderNotification } from './notify'

const HOLD_TTL_MINUTES = 15
const PAGE_SIZE = 100

export async function expireHolds() {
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
    take: PAGE_SIZE,
  })

  let expired = 0
  const skipped: string[] = []
  const failed: string[] = []

  for (const booking of expiredBookings) {
    try {
      const result = await getPrisma().$transaction(async (tx) => {
        const updated = await tx.booking.updateMany({
          where: {
            id: booking.id,
            status: 'PENDING',
            payments: { none: { status: 'PAID', unapplied: false } },
          },
          data: {
            status: 'CANCELLED',
            cancelledAt: new Date(),
            cancellationReason: `Hold expired after ${HOLD_TTL_MINUTES} minutes without payment`,
          },
        })

        if (updated.count === 0) {
          return { skipped: true }
        }

        await tx.bookingSlot.update({
          where: { id: booking.slotId },
          data: {
            bookedCount: { decrement: booking.quantity },
            status: 'AVAILABLE',
          },
        })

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
      console.error(`[Booking Cron / Expire Holds] Failed for booking ${booking.id}:`, err)
      failed.push(booking.id)
    }
  }

  return { expired, skipped: skipped.length, failed: failed.length, failedBookingIds: failed }
}

export async function vendorTimeout() {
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
    take: PAGE_SIZE,
  })

  let timedOut = 0
  const skipped: string[] = []
  const failed: string[] = []

  for (const booking of pendingBookings) {
    try {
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
      console.error(`[Booking Cron / Vendor Timeout] Failed for booking ${booking.id}:`, err)
      failed.push(booking.id)
    }
  }

  return { timedOut, skipped: skipped.length, failed: failed.length, failedBookingIds: failed }
}

export async function sendBookingReminders() {
  const now = new Date()
  const windowEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000)

  // Reminders treat a booking as payable when it is CONFIRMED or RESCHEDULED
  // (rescheduling keeps the payment/approval intact). PENDING is deliberately
  // excluded: an unpaid or unapproved REQUEST booking must not be reminded as
  // if it were confirmed.
  const bookings = await getPrisma().booking.findMany({
    where: {
      status: { in: ['CONFIRMED', 'RESCHEDULED'] },
      reminderSentAt: null,
      startAt: { gte: now, lte: windowEnd },
    },
    include: {
      slot: { select: { service: { select: { title: true } } } },
      customer: { select: { id: true } },
      vendor: { select: { id: true } },
    },
    take: PAGE_SIZE,
  })

  let sent = 0
  const skipped: string[] = []
  const failed: string[] = []

  for (const booking of bookings) {
    try {
      const updated = await getPrisma().booking.updateMany({
        where: { id: booking.id, reminderSentAt: null },
        data: { reminderSentAt: now },
      })

      if (updated.count === 0) {
        skipped.push(booking.id)
        continue
      }

      if (booking.customerId || booking.vendorId) {
        const serviceTitle = booking.slot?.service?.title || 'service'
        await sendBookingReminderNotification(
          booking.id,
          booking.customerId,
          booking.vendorId,
          serviceTitle,
          booking.startAt,
          booking.createdAt
        )
      }

      sent++
    } catch (err) {
      console.error(`[Booking Cron / Reminders] Failed for booking ${booking.id}:`, err)
      failed.push(booking.id)
    }
  }

  return { sent, skipped: skipped.length, failed: failed.length, failedBookingIds: failed }
}

export async function stuckNudge() {
  const now = new Date()
  const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000)

  // Same rule as reminders: a CONFIRMED or RESCHEDULED booking is eligible for
  // a "did the service happen?" nudge. PENDING (unpaid / unapproved REQUEST)
  // is excluded so it is never nudged as if the service had taken place.
  const candidates = await getPrisma().booking.findMany({
    where: {
      status: { in: ['CONFIRMED', 'RESCHEDULED'] },
      stuckNudgeAt: null,
      slot: { endAt: { lt: cutoff } },
    },
    include: {
      slot: { select: { id: true, service: { select: { title: true } } } },
      customer: { select: { id: true } },
      vendor: { select: { id: true } },
    },
    take: PAGE_SIZE,
  })

  let nudged = 0
  const skipped: string[] = []
  const failed: string[] = []

  for (const booking of candidates) {
    try {
      const updated = await getPrisma().booking.updateMany({
        where: { id: booking.id, stuckNudgeAt: null },
        data: { stuckNudgeAt: now },
      })

      if (updated.count === 0) {
        skipped.push(booking.id)
        continue
      }

      if (booking.customerId) {
        await createNotification(
          booking.customerId,
          NotificationType.BOOKING_REMINDER,
          'Booking Needs Attention',
          `Did the service for your booking "${booking.slot.service.title}" take place? The slot ended more than 24 hours ago but the booking was never completed.`
        )
      }

      if (booking.vendorId) {
        await createNotification(
          booking.vendorId,
          NotificationType.BOOKING_REMINDER,
          'Booking Needs Attention',
          `Did the service for your booking "${booking.slot.service.title}" take place? The slot ended more than 24 hours ago but the booking was never completed.`
        )
      }

      nudged++
    } catch (err) {
      console.error(`[Booking Cron / Stuck Nudge] Failed for booking ${booking.id}:`, err)
      failed.push(booking.id)
    }
  }

  return { nudged, skipped: skipped.length, failed: failed.length, failedBookingIds: failed }
}
