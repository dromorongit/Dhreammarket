import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { PerformanceLogger } from '@/lib/performance'
import { logInfo, logError } from '@/lib/logger'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { pesewasToGhs, decimalToNumber, type BookingPaymentInput } from './types'

export type CreateBookingPaymentResult = {
  payment: any
  checkoutUrl?: string
  reused?: boolean
  needsCheckout?: boolean
  error?: string
}

export async function createBookingPayment(
  input: BookingPaymentInput,
  perf?: PerformanceLogger
): Promise<CreateBookingPaymentResult> {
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

    // Look up by bookingId (not by payment id). A PENDING payment is reused so
    // a customer can never open two checkouts for the same booking. A PAID
    // payment is refused outright. These checks run before amount validation so
    // an existing payment is always reused/refused regardless of the amount
    // the caller happens to pass.
    const existingPayment = await getPrisma().bookingPayment.findFirst({
      where: { bookingId },
    })

    if (existingPayment) {
      if (existingPayment.status === 'PAID') {
        return { payment: null, error: 'Booking already paid' }
      }
      return {
        payment: existingPayment,
        checkoutUrl: existingPayment.authorizationUrl ?? undefined,
        reused: true,
      }
    }

    const amountDecimal = pesewasToGhs(amount)
    if (!amountDecimal.equals(booking.totalAmount)) {
      return { payment: null, error: 'Payment amount does not match booking total' }
    }

    if (currency !== booking.currency) {
      return { payment: null, error: 'Payment currency does not match booking currency' }
    }

    if (!paystackRef || !authorizationUrl) {
      return { payment: null, needsCheckout: true }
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
    return { payment, checkoutUrl: authorizationUrl }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error creating booking payment', error)
    return { payment: null, error: 'Failed to create booking payment' }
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

    // Refunds are manual at launch: no Paystack call, no reservation, no pending
    // amount. The amount due is recorded in booking_refund_claims.intent by the
    // caller; this function only validates the payment and confirms the refund
    // can be recorded against it.
    if (payment.booking.customerId) {
      await createNotification(
        payment.booking.customerId,
        NotificationType.BOOKING_CANCELLED,
        'Refund Will Be Processed',
        `A refund of ${decimalToNumber(refundAmountDecimal)} ${payment.currency} will be processed for your booking.`
      )
    }

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking refund recorded (manual at launch)', { paymentId, amount, reason })
    return { success: true }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error recording booking refund', error)
    return { success: false, error: 'Failed to record refund' }
  }
}