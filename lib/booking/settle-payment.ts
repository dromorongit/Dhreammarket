import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { PerformanceLogger } from '@/lib/performance'
import { logInfo, logError } from '@/lib/logger'
import type { PaystackVerifyResponse } from '@/lib/paystack'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { sendBookingCancelledNotification, sendBookingConfirmedNotification } from './notify'
import { pesewasToGhs } from './types'

export type SettlePaymentAction =
  | 'NO_OP'
  | 'UNCHANGED'
  | 'PAID_AND_CONFIRMED'
  | 'PAID_ONLY'
  | 'RETAKEN_AND_CONFIRMED'
  | 'CANCELLED_AND_RELEASED'
  | 'PAID_UNAPPLIED'

export interface SettlePaymentResult {
  settled: boolean
  action: SettlePaymentAction
  payment?: { id: string; status: string; reference: string; amount: Prisma.Decimal; unapplied: boolean } | null
  booking?: { id: string; status: string; customerId: string | null; vendorId: string; service?: { title: string; bookingMode: string } | null } | null
  cancelled?: boolean
  error?: string
}

const SETTLE_MAX_ATTEMPTS = 5
const IN_FLIGHT_PAYSTATUSES = new Set(['pending', 'ongoing', 'processing', 'queued', 'abandoned'])
const TERMINAL_FAILURE_PAYSTATUSES = new Set(['failed', 'cancelled'])

const HOLD_EXPIRY_REASON = 'Hold expired after 15 minutes without payment'
const PAYMENT_FAILURE_REASON = 'Payment failed'

function isRetryableConflict(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | undefined
  const code = String(e?.code ?? '')
  const message = String(e?.message ?? '')
  return (
    code === '40P01' ||
    code === '40001' ||
    code === 'P2034' ||
    /could not serialize access/i.test(message) ||
    /deadlock detected/i.test(message) ||
    /serialization failure/i.test(message)
  )
}

async function runSerializableSettle<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < SETTLE_MAX_ATTEMPTS; attempt++) {
    try {
      return await getPrisma().$transaction(
        async (tx) => {
          return await fn(tx)
        },
        { maxWait: 5000, timeout: 20000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      )
    } catch (error) {
      lastError = error
      if (!isRetryableConflict(error) || attempt === SETTLE_MAX_ATTEMPTS - 1) {
        break
      }
    }
  }
  throw lastError
}

async function releaseSlotIfHeld(tx: Prisma.TransactionClient, slotId: string, quantity: number): Promise<void> {
  const current = await tx.bookingSlot.findUnique({
    where: { id: slotId },
    select: { bookedCount: true, status: true },
  })
  if (!current || current.bookedCount <= 0) return
  const nextBooked = Math.max(0, current.bookedCount - quantity)
  await tx.bookingSlot.update({
    where: { id: slotId },
    data: {
      bookedCount: nextBooked,
      ...(nextBooked === 0 ? { status: 'AVAILABLE' } : {}),
    },
  })
}

export async function settleBookingPayment(
  reference: string,
  paystackResult: PaystackVerifyResponse,
  perf?: PerformanceLogger
): Promise<SettlePaymentResult> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0
  const now = new Date()

  try {
    const outcome = await runSerializableSettle(async (tx): Promise<SettlePaymentResult> => {
      const payment = await tx.bookingPayment.findUnique({
        where: { reference },
        include: {
          booking: {
            include: {
              slot: true,
              service: { select: { title: true, bookingMode: true } },
              customer: { select: { id: true, email: true } },
              vendor: { select: { id: true, email: true } },
            },
          },
        },
      })

      if (!payment) {
        return { settled: false, action: 'UNCHANGED', error: 'Payment not found' }
      }

      if (payment.status === 'PAID') {
        logInfo('settleBookingPayment: payment already paid, no-op', {
          reference,
          paymentId: payment.id,
          bookingId: payment.bookingId,
        })
        return { settled: true, action: 'NO_OP', payment, booking: payment.booking }
      }

      const booking = payment.booking
      const slot = booking.slot

      const dataStatus = String(paystackResult.data.status ?? '').toLowerCase()
      const success = paystackResult.status === true && dataStatus === 'success'

      const amountReceived = pesewasToGhs(paystackResult.data.amount)
      const amountReceivedGhs = Number(amountReceived.toNumber())
      const amountOk = amountReceived.equals(payment.amount)
      const currencyOk = paystackResult.data.currency === payment.currency
      const awaitingPayment = booking.status === 'PENDING'

      const hasPaidSibling = await tx.bookingPayment.findFirst({
        where: { bookingId: booking.id, status: 'PAID', id: { not: payment.id }, unapplied: false },
      })
      const isDuplicate = booking.status === 'CONFIRMED' || !!hasPaidSibling

      if (!success) {
        if (IN_FLIGHT_PAYSTATUSES.has(dataStatus)) {
          return { settled: true, action: 'UNCHANGED', payment, booking }
        }
        if (TERMINAL_FAILURE_PAYSTATUSES.has(dataStatus)) {
          // A non-success may only mark this payment FAILED: never cancel the
          // booking or release the slot, and never touch a duplicate.
          await tx.bookingPayment.update({
            where: { id: payment.id },
            data: { status: 'FAILED' },
          })
          if (isDuplicate || booking.status !== 'PENDING') {
            return { settled: true, action: 'UNCHANGED', payment, booking }
          }
          // A booking that already has a PAID payment must not be cancelled by
          // a later failed payment on it. Unapplied PAID payments don't count.
          const paidSibling = await tx.bookingPayment.findFirst({
            where: { bookingId: booking.id, status: 'PAID', id: { not: payment.id }, unapplied: false },
          })
          if (paidSibling) {
            return { settled: true, action: 'UNCHANGED', payment, booking }
          }
          await tx.booking.update({
            where: { id: booking.id },
            data: { status: 'CANCELLED', cancelledAt: now, cancellationReason: `Payment ${dataStatus}` },
          })
          if (slot) await releaseSlotIfHeld(tx, slot.id, booking.quantity)
          return { settled: true, action: 'CANCELLED_AND_RELEASED', payment, booking }
        }
        return { settled: true, action: 'UNCHANGED', payment, booking }
      }

      // Money received. It applies to the booking only when the booking is
      // awaiting payment and the amount/currency match, or when it retakes a
      // cancelled booking under the exact hold-expiry / payment-failure rules.
      // Anything else (duplicate, late, wrong amount/currency) is settled PAID
      // but flagged unapplied: the money cannot pay for this booking.
      await tx.bookingPayment.update({
        where: { id: payment.id },
        data: { status: 'PAID', paidAt: now },
      })

      const isRetakeReason =
        booking.status === 'CANCELLED' &&
        (booking.cancellationReason === HOLD_EXPIRY_REASON || booking.cancellationReason === PAYMENT_FAILURE_REASON)

      // Money applies to the booking only when the booking is awaiting payment,
      // the amount/currency match, and there is no other PAID payment (a
      // second charge on an already-paid REQUEST booking is a duplicate, not a
      // normal payment).
      const canApply = awaitingPayment && amountOk && currencyOk && !isDuplicate
      const canRetake =
        isRetakeReason &&
        amountOk &&
        currencyOk &&
        !!slot &&
        slot.status === 'AVAILABLE' &&
        new Date(slot.startAt) > now &&
        slot.bookedCount + booking.quantity <= slot.capacity

      if (canApply) {
        const bookingMode = booking.service?.bookingMode ?? 'INSTANT'
        if (bookingMode === 'REQUEST') {
          return { settled: true, action: 'PAID_ONLY', payment: { ...payment, unapplied: false }, booking }
        }
        await tx.booking.update({
          where: { id: booking.id },
          data: { status: 'CONFIRMED', confirmedAt: now },
        })
        return { settled: true, action: 'PAID_AND_CONFIRMED', payment: { ...payment, unapplied: false }, booking }
      }

      if (canRetake) {
        await tx.bookingSlot.update({
          where: { id: slot!.id },
          data: { bookedCount: { increment: booking.quantity } },
        })

        // REQUEST-mode services are retaken into PENDING: the slot is held
        // but the vendor must still approve before the booking confirms.
        const bookingMode = booking.service?.bookingMode ?? 'INSTANT'
        if (bookingMode === 'REQUEST') {
          await tx.booking.update({
            where: { id: booking.id },
            data: { status: 'PENDING', confirmedAt: null },
          })
          return {
            settled: true,
            action: 'RETAKEN_AND_CONFIRMED',
            payment: { ...payment, unapplied: false },
            booking: { ...booking, status: 'PENDING' },
          }
        }

        await tx.booking.update({
          where: { id: booking.id },
          data: { status: 'CONFIRMED', confirmedAt: now },
        })
        return { settled: true, action: 'RETAKEN_AND_CONFIRMED', payment: { ...payment, unapplied: false }, booking }
      }

      // Money can't apply to the booking: flag it unapplied. A wrong amount or
      // currency on a PENDING booking still cancels the booking and frees the
      // slot once (the payment is settled but cannot apply to it).
      const reason =
        !amountOk || !currencyOk
          ? `Amount or currency mismatch: received GHS ${amountReceivedGhs} ${paystackResult.data.currency}, booking total GHS ${booking.totalAmount} ${booking.currency}`
          : booking.status === 'CANCELLED'
            ? `Booking already cancelled${booking.cancellationReason ? ` (${booking.cancellationReason})` : ''}`
            : 'Slot is not available for retake'

      await tx.bookingPayment.update({
        where: { id: payment.id },
        data: { unapplied: true },
      })

      if (awaitingPayment && (!amountOk || !currencyOk)) {
        await tx.booking.update({
          where: { id: booking.id },
          data: { status: 'CANCELLED', cancelledAt: now, cancellationReason: reason },
        })
        if (slot) await releaseSlotIfHeld(tx, slot.id, booking.quantity)
      }

      return {
        settled: true,
        action: 'PAID_UNAPPLIED',
        payment: { ...payment, unapplied: true },
        booking,
        cancelled: awaitingPayment && (!amountOk || !currencyOk),
      }
    })

    perf?.markPrismaEnd(prismaPerfStart)
    await notifyAfterCommit(outcome)
    return outcome
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('settleBookingPayment failed', error, { reference })
    return { settled: false, action: 'UNCHANGED', error: 'Failed to settle payment' }
  }
}

async function notifyAfterCommit(outcome: SettlePaymentResult): Promise<void> {
  const { action, booking, payment, cancelled } = outcome
  if (!booking) return

  const customerId = booking.customerId ?? null
  const vendorId = booking.vendorId
  const serviceTitle = booking.service?.title ?? ''

  try {
    if (action === 'PAID_AND_CONFIRMED') {
      await sendBookingConfirmedNotification(booking.id, customerId, vendorId, serviceTitle)
    } else if (action === 'RETAKEN_AND_CONFIRMED') {
      const bookingMode = booking.service?.bookingMode
      if (bookingMode === 'REQUEST') {
        // Retaken REQUEST booking is PENDING awaiting vendor approval: notify
        // the vendor to confirm, do not send a confirmed notification yet.
        if (vendorId) {
          await createNotification(
            vendorId,
            NotificationType.BOOKING_CONFIRMED,
            'New Booking Request',
            `A retaken booking for your service "${serviceTitle}" requires your confirmation.`
          )
        }
      } else {
        await sendBookingConfirmedNotification(booking.id, customerId, vendorId, serviceTitle)
      }
    } else if (action === 'CANCELLED_AND_RELEASED') {
      await sendBookingCancelledNotification(
        booking.id,
        customerId,
        vendorId,
        serviceTitle,
        payment ? Number(payment.amount.toNumber()) : null,
        'admin'
      )
    } else if (action === 'PAID_ONLY') {
      if (customerId) {
        await createNotification(
          customerId,
          NotificationType.BOOKING_CONFIRMED,
          'Payment Received',
          `Your payment for "${serviceTitle}" has been received. Awaiting vendor confirmation.`
        )
      }
      await createNotification(
        vendorId,
        NotificationType.BOOKING_CONFIRMED,
        'New Booking Request',
        `A new booking request for your service "${serviceTitle}" requires your confirmation.`
      )
    } else if (action === 'PAID_UNAPPLIED') {
      // Money received that cannot apply to this booking. Tell the customer it
      // will be refunded instead of alerting the 'system' user. The booking
      // and slot are left untouched (unless a wrong-amount payment on a PENDING
      // booking cancelled it, in which case notify that too).
      if (customerId) {
        await createNotification(
          customerId,
          NotificationType.BOOKING_CANCELLED,
          'Payment Will Be Refunded',
          `Your payment ${payment?.reference ?? 'unknown'} for "${serviceTitle}" could not be applied to this booking and will be refunded.`
        )
      }
      if (cancelled) {
        await sendBookingCancelledNotification(
          booking.id,
          customerId,
          vendorId,
          serviceTitle,
          payment ? Number(payment.amount.toNumber()) : null,
          'admin'
        )
      }
    }
  } catch (error) {
    logError('settleBookingPayment notification failed', error, { bookingId: booking.id, action })
  }

  try {
    const meaningful =
      action === 'PAID_AND_CONFIRMED' ||
      action === 'RETAKEN_AND_CONFIRMED' ||
      action === 'CANCELLED_AND_RELEASED' ||
      action === 'PAID_ONLY' ||
      action === 'PAID_UNAPPLIED'
    if (!meaningful) return
    const admins = await getPrisma().user.findMany({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    const title = action === 'PAID_UNAPPLIED' ? 'Unapplied Payment' : 'Payment Settled'
    await Promise.all(
      admins.map((admin) =>
        createNotification(admin.id, NotificationType.SYSTEM_ALERT, title, `Booking ${booking.id}: ${action}.`)
      )
    )
  } catch (error) {
    logError('settleBookingPayment admin notification failed', error, { bookingId: booking.id, action })
  }
}
