import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { PerformanceLogger } from '@/lib/performance'
import { logInfo, logError } from '@/lib/logger'
import { verifyPaystackPayment, createPaystackRefund } from '@/lib/paystack'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { BOOKING_STATUSES, type BookingPaymentInput, ghsToPesewas, pesewasToGhs, decimalToNumber } from './types'

// Stored in paystackRefundRef when a refund could not be confirmed as accepted or
// definitely rejected by Paystack. The reservation is kept (never rolled back) and
// createPaystackRefund is never re-sent for such a payment - an admin must resolve it manually.
export const PAYSTACK_REFUND_MANUAL_CHECK = 'paystack-refund-manual-check'

export async function createBookingPayment(
  input: BookingPaymentInput,
  perf?: PerformanceLogger
): Promise<{ payment: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const { bookingId, amount, currency, reference, paystackRef, authorizationUrl } = input

    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      select: { id: true, totalAmount: true, currency: true, status: true, customerId: true, vendorId: true, slot: { select: { service: { select: { title: true } } } } },
    })

    if (!booking) {
      return { payment: null, error: 'Booking not found' }
    }

    if (booking.status !== 'PENDING') {
      return { payment: null, error: 'Booking is not in pending status' }
    }

    const amountDecimal = pesewasToGhs(amount)
    if (!amountDecimal.equals(booking.totalAmount)) {
      return { payment: null, error: 'Payment amount does not match booking total' }
    }

    if (currency !== booking.currency) {
      return { payment: null, error: 'Payment currency does not match booking currency' }
    }

    const existingPayment = await getPrisma().bookingPayment.findUnique({
      where: { id: bookingId },
    })

    if (existingPayment) {
      return { payment: null, error: 'Payment already exists for this booking' }
    }

    const payment = await getPrisma().bookingPayment.create({
      data: {
        bookingId,
        type: 'DEPOSIT',
        amount: amountDecimal,
        currency,
        status: 'PENDING',
        reference,
        paystackRef,
        authorizationUrl,
      },
    })

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking payment created', { paymentId: payment.id, bookingId, amount: amountDecimal.toString() })
    return { payment }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error creating booking payment', error)
    return { payment: null, error: 'Failed to create booking payment' }
  }
}

export async function verifyBookingPayment(reference: string, perf?: PerformanceLogger): Promise<{ payment: any; booking: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const payment = await getPrisma().bookingPayment.findUnique({
      where: { reference },
      include: {
        booking: {
          include: {
            slot: { select: { service: { select: { title: true } } } },
            customer: { select: { id: true, email: true } },
            vendor: { select: { id: true, email: true } },
          },
        },
      },
    })

    if (!payment) {
      return { payment: null, booking: null, error: 'Payment not found' }
    }

    if (payment.status === 'PAID') {
      return { payment, booking: payment.booking, error: 'Payment already verified' }
    }

    const paystackResponse = await verifyPaystackPayment(payment.paystackRef || reference)

    if (!paystackResponse.status || paystackResponse.data.status !== 'success') {
      await getPrisma().bookingPayment.update({
        where: { id: payment.id },
        data: { status: 'FAILED' },
      })

      return { payment: null, booking: null, error: 'Payment verification failed' }
    }

    const verifiedAmount = pesewasToGhs(paystackResponse.data.amount)

    if (!verifiedAmount.equals(payment.amount)) {
      await getPrisma().bookingPayment.update({
        where: { id: payment.id },
        data: { status: 'FAILED' },
      })

      return { payment: null, booking: null, error: 'Payment amount mismatch' }
    }

    const updatedPayment = await getPrisma().bookingPayment.update({
      where: { id: payment.id },
      data: {
        status: 'PAID',
        paidAt: new Date(),
      },
    })

    await getPrisma().booking.update({
      where: { id: payment.bookingId },
      data: { status: 'CONFIRMED', confirmedAt: new Date() },
    })

    if (payment.booking.customerId) {
      await createNotification(
        payment.booking.customerId,
        NotificationType.BOOKING_CONFIRMED,
        'Booking Confirmed',
        `Your booking for "${payment.booking.slot.service.title}" has been confirmed. Payment received.`
      )
    }

    await createNotification(
      payment.booking.vendorId,
      NotificationType.BOOKING_CONFIRMED,
      'Booking Confirmed',
      `A booking for your service "${payment.booking.slot.service.title}" has been confirmed and paid.`
    )

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking payment verified', { paymentId: payment.id, bookingId: payment.bookingId })
    return { payment: updatedPayment, booking: payment.booking }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error verifying booking payment', error)
    return { payment: null, booking: null, error: 'Failed to verify payment' }
  }
}

export async function handlePaystackWebhook(
  reference: string,
  event: string,
  perf?: PerformanceLogger
): Promise<{ success: boolean; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const payment = await getPrisma().bookingPayment.findUnique({
      where: { reference },
      include: {
        booking: {
          include: {
            slot: { select: { service: { select: { title: true } } } },
            customer: { select: { id: true, email: true } },
            vendor: { select: { id: true, email: true } },
          },
        },
      },
    })

    if (!payment) {
      return { success: false, error: 'Payment not found' }
    }

    switch (event) {
      case 'charge.success': {
        if (payment.status === 'PAID') {
          return { success: true }
        }

        await getPrisma().bookingPayment.update({
          where: { id: payment.id },
          data: { status: 'PAID', paidAt: new Date() },
        })

        await getPrisma().booking.update({
          where: { id: payment.bookingId },
          data: { status: 'CONFIRMED', confirmedAt: new Date() },
        })

        if (payment.booking.customerId) {
          await createNotification(
            payment.booking.customerId,
            NotificationType.BOOKING_CONFIRMED,
            'Booking Confirmed',
            `Your booking for "${payment.booking.slot.service.title}" has been confirmed.`
          )
        }

        await createNotification(
          payment.booking.vendorId,
          NotificationType.BOOKING_CONFIRMED,
          'Booking Confirmed',
          `A booking for your service "${payment.booking.slot.service.title}" has been confirmed.`
        )

        break
      }

      case 'charge.failed': {
        await getPrisma().bookingPayment.update({
          where: { id: payment.id },
          data: { status: 'FAILED' },
        })

        await getPrisma().booking.update({
          where: { id: payment.bookingId },
          data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: 'Payment failed' },
        })

        await getPrisma().bookingSlot.update({
          where: { id: payment.booking.slotId },
          data: {
            bookedCount: { decrement: payment.booking.quantity },
            status: 'AVAILABLE',
          },
        })

        break
      }
    }

    perf?.markPrismaEnd(prismaPerfStart)
    return { success: true }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error handling booking payment webhook', error)
    return { success: false, error: 'Failed to process webhook' }
  }
}

export async function getBookingPaymentByReference(reference: string, perf?: PerformanceLogger): Promise<any> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const payment = await getPrisma().bookingPayment.findUnique({
      where: { reference },
      include: {
        booking: {
          include: {
            slot: { select: { id: true, startAt: true, endAt: true, price: true } },
            service: { select: { id: true, title: true, slug: true } },
            customer: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
            vendor: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
          },
        },
      },
    })

    perf?.markPrismaEnd(prismaPerfStart)
    return payment
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error fetching booking payment', error)
    throw error
  }
}

export async function refundBookingPayment(
  paymentId: string,
  amount: number, // pesewas input
  reason: string,
  perf?: PerformanceLogger,
  offline = false
): Promise<{ success: boolean; error?: string; needsManualCheck?: boolean }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const payment = await getPrisma().bookingPayment.findUnique({
      where: { id: paymentId },
      include: { booking: { include: { slot: { select: { service: { select: { title: true } } } } } } },
    })

    if (!payment) {
      return { success: false, error: 'Payment not found' }
    }

    if (payment.status !== 'PAID') {
      return { success: false, error: 'Payment is not in paid status' }
    }

    const refundAmountDecimal = pesewasToGhs(amount)
    const paymentAmountDecimal = new Prisma.Decimal(payment.amount?.toString() ?? '0')
    if (refundAmountDecimal.gt(paymentAmountDecimal)) {
      return { success: false, error: 'Refund amount exceeds payment amount' }
    }

    const refundedAmountDecimal = new Prisma.Decimal(payment.refundedAmount?.toString() ?? '0')
    const remaining = paymentAmountDecimal.sub(refundedAmountDecimal)
    if (refundAmountDecimal.gt(remaining)) {
      return { success: false, error: 'Refund amount exceeds remaining refundable amount' }
    }

    // Never re-send a refund already marked for a manual check.
    if (payment.paystackRefundRef === PAYSTACK_REFUND_MANUAL_CHECK) {
      return {
        success: false,
        error: 'Refund already pending manual check; do not retry',
        needsManualCheck: true,
      }
    }

    // Offline payments (cash, walk-in, WhatsApp) are recorded without calling Paystack.
    if (offline || !payment.paystackRef) {
      const reserved = await getPrisma().$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          UPDATE "booking_payments"
          SET "refundedAmount" = "refundedAmount" + ${refundAmountDecimal},
              "status" = CASE WHEN ("refundedAmount" + ${refundAmountDecimal}) >= "amount" THEN 'REFUNDED'::"PaymentStatus" ELSE "status" END,
              "updatedAt" = NOW()
          WHERE "id" = ${paymentId}
            AND "status" = 'PAID'
            AND ("amount" - "refundedAmount") >= ${refundAmountDecimal}
          RETURNING "id"
        `)
        return rows.length > 0
      })

      if (!reserved) {
        return { success: false, error: 'Refund amount exceeds remaining refundable amount' }
      }

      const updated = await getPrisma().bookingPayment.findUnique({ where: { id: paymentId }, select: { refundedAmount: true, amount: true } })
      const newRefunded = updated?.refundedAmount ?? refundedAmountDecimal.add(refundAmountDecimal)

      if (payment.booking.customerId) {
        await createNotification(
          payment.booking.customerId,
          NotificationType.BOOKING_CANCELLED,
          'Refund Recorded',
          `A refund of ${decimalToNumber(refundAmountDecimal)} ${payment.currency} has been recorded for your booking.`
        )
      }

      perf?.markPrismaEnd(prismaPerfStart)
      logInfo('Offline booking refund recorded', { paymentId, amount, reason, refundedAmount: newRefunded.toString() })
      return { success: true }
    }

    // Reserve the refundable amount atomically before calling Paystack to prevent double refunds.
    const reserved = await getPrisma().$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        UPDATE "booking_payments"
        SET "refundedAmount" = "refundedAmount" + ${refundAmountDecimal},
            "refundPendingAmount" = "refundPendingAmount" + ${refundAmountDecimal},
            "updatedAt" = NOW()
        WHERE "id" = ${paymentId}
          AND "status" = 'PAID'
          AND ("amount" - "refundedAmount") >= ${refundAmountDecimal}
        RETURNING "id"
      `)
      return rows.length > 0
    })

    if (!reserved) {
      return { success: false, error: 'Refund amount exceeds remaining refundable amount' }
    }

    const refundResult = await createPaystackRefund(payment.paystackRef || payment.reference, amount)

    if (refundResult.success) {
      // Paystack accepted the refund. Keep the reservation; the refund.processed webhook
      // finalizes it. Record the Paystack refund reference.
      await getPrisma().bookingPayment.update({
        where: { id: paymentId },
        data: {
          paystackRefundRef: refundResult.refund?.reference ?? null,
        },
      })

      if (payment.booking.customerId) {
        await createNotification(
          payment.booking.customerId,
          NotificationType.BOOKING_CANCELLED,
          'Refund Initiated',
          `A refund of ${decimalToNumber(refundAmountDecimal)} ${payment.currency} has been initiated for your booking. It will be completed once processed by the payment provider.`
        )
      }

      perf?.markPrismaEnd(prismaPerfStart)
      logInfo('Booking refund initiated', { paymentId, amount, reason, paystackRefundRef: refundResult.refund?.reference })
      return { success: true }
    }

    const error = refundResult.error
    // Roll back the reservation only when Paystack definitely rejected the refund
    // (a parsed Paystack error message, i.e. messageSource === 'PAYSTACK', on a 4xx
    // status that is not a transient client error). 5xx, 408 and 429 are not definite:
    // keep the reservation, mark for manual check, and never re-send to Paystack.
    const httpStatus = error?.httpStatus
    const definitelyRejected =
      error?.code === 'API_ERROR' &&
      error?.messageSource === 'PAYSTACK' &&
      typeof httpStatus === 'number' &&
      httpStatus >= 400 &&
      httpStatus < 500 &&
      httpStatus !== 408 &&
      httpStatus !== 429

    if (definitelyRejected) {
      await getPrisma().$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`
          UPDATE "booking_payments"
          SET "refundedAmount" = GREATEST("refundedAmount" - ${refundAmountDecimal}, 0),
              "refundPendingAmount" = GREATEST("refundPendingAmount" - ${refundAmountDecimal}, 0),
              "updatedAt" = NOW()
          WHERE "id" = ${paymentId}
        `)
      })
      perf?.markPrismaEnd(prismaPerfStart)
      logInfo('Booking refund rejected by Paystack, reservation rolled back', {
        paymentId,
        amount,
        reason,
        code: error.code,
        message: error.message,
        httpStatus: error.httpStatus,
      })
      return { success: false, error: error.message || 'Refund rejected by payment provider' }
    }

    // Timeout, network error, or unclear response: keep the reservation, mark for
    // manual check, never re-send to Paystack.
    await getPrisma().bookingPayment.update({
      where: { id: paymentId },
      data: { paystackRefundRef: PAYSTACK_REFUND_MANUAL_CHECK },
    })

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking refund kept for manual check; not re-sent to Paystack', {
      paymentId,
      amount,
      reason,
      code: error?.code,
      message: error?.message,
      httpStatus: error?.httpStatus,
    })
    return {
      success: false,
      error: error?.message || 'Refund could not be confirmed; pending manual check',
      needsManualCheck: true,
    }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error initiating booking refund', error)
    return { success: false, error: 'Failed to initiate refund' }
  }
}