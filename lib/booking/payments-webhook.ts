import { NextResponse } from 'next/server'
import crypto from 'crypto'
import { getPrisma } from '@/lib/prisma'
import { verifyPaystackPayment, listPaystackRefunds } from '@/lib/paystack'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { logInfo, logError } from '@/lib/logger'
import { getVendorResponseHours } from '@/lib/feature-flags'
import {
  claimRefundBooking,
  releaseRefundClaim,
} from '@/lib/booking/refund-guard'

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY

function verifyPaystackSignature(body: string, signature: string | undefined): boolean {
  if (!signature) return false
  if (!PAYSTACK_SECRET_KEY) return false

  const expectedSignature = crypto
    .createHmac('sha512', PAYSTACK_SECRET_KEY)
    .update(body)
    .digest('hex')

  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expectedSignature, 'hex')
    )
  } catch {
    return false
  }
}

function pesewasToGhs(pesewas: number) {
  const { Prisma } = require('@prisma/client')
  return new Prisma.Decimal(pesewas).div(100)
}

function isRefundEvent(event: string | undefined): boolean {
  return typeof event === 'string' && event.startsWith('refund.')
}

async function handleRefundWebhook(
  body: string,
  signature: string | undefined,
  parsedBody: { event?: string; data?: Record<string, any> }
): Promise<NextResponse> {
  if (!verifyPaystackSignature(body, signature)) {
    logError('[Booking Refund Webhook] Invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  const event = parsedBody.event
  const data = parsedBody.data
  const transactionReference = data?.transaction_reference ?? data?.transaction?.reference

  if (!transactionReference) {
    logError('[Booking Refund Webhook] Missing transaction reference')
    return NextResponse.json({ error: 'Missing transaction reference' }, { status: 400 })
  }

  const listResult = await listPaystackRefunds(transactionReference)
  if (!listResult.success) {
    logError('[Booking Refund Webhook] Failed to list refunds', new Error(listResult.error?.message ?? 'unknown'))
    return NextResponse.json({ error: 'Failed to list refunds' }, { status: 502 })
  }

  const paystackRefunds = listResult.refunds
  if (paystackRefunds.length === 0) {
    return NextResponse.json({ received: true, reconciled: 0 })
  }

  const payment = await getPrisma().bookingPayment.findFirst({
    where: { paystackRef: transactionReference },
    include: { booking: { include: { slot: { select: { service: { select: { title: true } } } } } } },
  })

  if (!payment) {
    logError('[Booking Refund Webhook] Payment not found for transaction', { transactionReference })
    return NextResponse.json({ received: true, reconciled: 0 })
  }

  let reconciled = 0
  for (const paystackRefund of paystackRefunds) {
    if (payment.status === 'REFUNDED') continue

    const refundAmountGhs = pesewasToGhs(paystackRefund.amount)
    if (!refundAmountGhs.equals(payment.amount) && !refundAmountGhs.lte(payment.amount)) {
      continue
    }

    const isProcessed = paystackRefund.status === 'processed'
    const isFailed = ['failed', 'needs_attention'].includes(paystackRefund.status)

    if (isProcessed) {
      await getPrisma().bookingPayment.update({
        where: { id: payment.id },
        data: {
          status: 'REFUNDED',
          refundedAmount: payment.amount,
          paystackRefundRef: String(paystackRefund.id),
        },
      })

      const booking = await getPrisma().booking.findUnique({
        where: { id: payment.bookingId },
        select: { status: true, slotId: true, quantity: true, customerId: true },
      })

      if (booking) {
        await getPrisma().booking.update({
          where: { id: payment.bookingId },
          data: { status: 'REFUNDED', refundedAt: new Date() },
        })

        const slotReleasedStatuses = ['CANCELLED', 'REFUNDED']
        if (!slotReleasedStatuses.includes(booking.status)) {
          await getPrisma().bookingSlot.update({
            where: { id: booking.slotId },
            data: { bookedCount: { decrement: booking.quantity }, status: 'AVAILABLE' },
          })
        }
      }

      if (payment.booking.customerId) {
        await createNotification(
          payment.booking.customerId,
          NotificationType.BOOKING_CANCELLED,
          'Refund Processed',
          `A refund of ${payment.amount.toString()} ${payment.currency} has been processed for your booking.`
        )
      }

      reconciled++
    } else if (isFailed) {
      const failedAmount = pesewasToGhs(paystackRefund.amount ?? 0)
      const currentRefunded = payment.refundedAmount ?? new (require('@prisma/client').Prisma.Decimal)(0)
      await getPrisma().bookingPayment.update({
        where: { id: payment.id },
        data: {
          status: 'PAID',
          refundedAmount: failedAmount.gt(0)
            ? (failedAmount.gte(currentRefunded) ? new (require('@prisma/client').Prisma.Decimal)(0) : currentRefunded.sub(failedAmount))
            : new (require('@prisma/client').Prisma.Decimal)(0),
          paystackRefundRef: String(paystackRefund.id),
        },
      })
      logInfo('[Booking Refund Webhook] Refund failed; reserved amount rolled back', { paymentId: payment.id, refundId: paystackRefund.id })
    }
  }

  return NextResponse.json({ received: true, reconciled })
}

async function releaseSlotIfNeeded(slotId: string, quantity: number, bookingStatus: string) {
  const slotReleasedStatuses = ['CANCELLED', 'REFUNDED']
  if (slotReleasedStatuses.includes(bookingStatus)) {
    return false
  }
  await getPrisma().bookingSlot.update({
    where: { id: slotId },
    data: { bookedCount: { decrement: quantity }, status: 'AVAILABLE' },
  })
  return true
}

async function autoRefundDeposit(paymentId: string, bookingId: string, reason: string) {
  const payment = await getPrisma().bookingPayment.findUnique({
    where: { id: paymentId },
    select: { paystackRef: true, amount: true, currency: true },
  })

  if (!payment?.paystackRef) {
    logError('[Auto Refund] No paystackRef for payment', { paymentId })
    return { success: false, error: 'No paystackRef' }
  }

  const claim = await claimRefundBooking(bookingId, {
    outcome: 'WEBHOOK_REFUND',
    reason,
    claimToken: `refund-${paymentId}-${crypto.randomUUID()}`,
    claimedAt: new Date().toISOString(),
  })
  if (!claim.claimed) {
    return { success: false, error: 'Refund already being processed' }
  }

  const { createPaystackRefund } = await import('@/lib/paystack')
  const refundResult = await createPaystackRefund(payment.paystackRef, Math.round(Number(payment.amount) * 100))

  if (refundResult.success) {
    await getPrisma().bookingPayment.update({
      where: { id: paymentId },
      data: { status: 'REFUNDED', refundedAmount: payment.amount, paystackRefundRef: refundResult.refund?.id ? String(refundResult.refund.id) : undefined },
    })
    await getPrisma().booking.update({
      where: { id: bookingId },
      data: { status: 'REFUNDED', refundedAt: new Date(), cancellationReason: reason },
    })
    return { success: true }
  } else {
    logError('[Auto Refund] Failed to create refund', new Error(refundResult.error?.message ?? 'unknown'), { paymentId })
    await releaseRefundClaim(bookingId)
    return { success: false, error: refundResult.error?.message }
  }
}

export async function handleBookingWebhook(
  body: string,
  signature: string | undefined,
  parsedBody: { event?: string; data?: Record<string, any> }
): Promise<NextResponse> {
  if (!verifyPaystackSignature(body, signature)) {
    logError('[Booking Webhook] Invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  try {
    const event = parsedBody.event

    if (isRefundEvent(event)) {
      return handleRefundWebhook(body, signature, parsedBody)
    }

    const data = parsedBody.data
    const reference = data?.reference ?? data?.transaction_reference ?? data?.transaction?.reference

    if (!reference) {
      return NextResponse.json({ received: true })
    }

    const payment = await getPrisma().bookingPayment.findUnique({
      where: { reference },
      include: {
        booking: {
          include: {
            slot: { select: { id: true, service: { select: { title: true } }, startAt: true, capacity: true, bookedCount: true } },
            customer: { select: { id: true, email: true } },
            vendor: { select: { id: true, email: true } },
            service: { select: { bookingMode: true, depositAmount: true, category: { select: { policy: { select: { depositPct: true } } } } } },
          },
        },
      },
    })

    if (!payment) {
      return NextResponse.json({ received: true })
    }

    if (payment.status === 'PAID') {
      return NextResponse.json({ received: true, alreadyProcessed: true })
    }

    const paystackResponse = await verifyPaystackPayment(payment.paystackRef || reference)
    const paymentStatus = paystackResponse.data.status

    if (paymentStatus !== 'success') {
      const isAbandoned = paymentStatus === 'abandoned'
      const isCancelled = paymentStatus === 'cancelled'
      const failedStatus = (isAbandoned || isCancelled) ? 'CANCELLED' : 'FAILED'

      await getPrisma().bookingPayment.update({
        where: { id: payment.id },
        data: { status: 'FAILED' },
      })

      const currentBooking = await getPrisma().booking.findUnique({
        where: { id: payment.bookingId },
        select: { status: true, slotId: true, quantity: true },
      })

      if (currentBooking && currentBooking.status !== 'CANCELLED') {
        await getPrisma().booking.update({
          where: { id: payment.bookingId },
          data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: `Payment ${failedStatus.toLowerCase()}` },
        })

        await releaseSlotIfNeeded(currentBooking.slotId, currentBooking.quantity, currentBooking.status)
      }

      if (payment.booking.customerId) {
        await createNotification(
          payment.booking.customerId,
          NotificationType.BOOKING_CANCELLED,
          'Payment Failed',
          `Your payment for "${payment.booking.slot.service.title}" could not be completed.`
        )
      }

      return NextResponse.json({ received: true })
    }

    const verifiedAmount = pesewasToGhs(paystackResponse.data.amount)
    const expectedAmount = payment.amount
    const verifiedCurrency = paystackResponse.data.currency

    if (!verifiedAmount.equals(expectedAmount) || verifiedCurrency !== payment.currency) {
      await getPrisma().bookingPayment.update({
        where: { id: payment.id },
        data: { status: 'FAILED' },
      })

      const currentBooking = await getPrisma().booking.findUnique({
        where: { id: payment.bookingId },
        select: { status: true, slotId: true, quantity: true },
      })

      if (currentBooking && currentBooking.status !== 'CANCELLED') {
        await getPrisma().booking.update({
          where: { id: payment.bookingId },
          data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: 'Payment amount mismatch' },
        })

        await releaseSlotIfNeeded(currentBooking.slotId, currentBooking.quantity, currentBooking.status)
      }

      return NextResponse.json({ received: true, error: 'Amount mismatch' })
    }

    const currentBooking = await getPrisma().booking.findUnique({
      where: { id: payment.bookingId },
      select: { status: true, slotId: true, quantity: true, slot: { select: { capacity: true, bookedCount: true, startAt: true } } },
    })

    if (!currentBooking) {
      return NextResponse.json({ received: true })
    }

    if (currentBooking.status === 'CANCELLED' || currentBooking.status === 'REFUNDED') {
      const slot = currentBooking.slot
      const isSlotFree = slot && slot.bookedCount < slot.capacity
      const isSlotFuture = slot && new Date(slot.startAt) > new Date()

      if (isSlotFree && isSlotFuture) {
        const claimResult = await getPrisma().booking.updateMany({
          where: {
            id: payment.bookingId,
            status: { in: ['CANCELLED', 'REFUNDED'] },
          },
          data: {
            status: 'CONFIRMED',
            confirmedAt: new Date(),
            cancelledAt: null,
            cancellationReason: null,
            refundedAt: null,
          },
        })

        if (claimResult.count > 0) {
          await getPrisma().bookingPayment.update({
            where: { id: payment.id },
            data: { status: 'PAID', paidAt: new Date() },
          })

          if (payment.booking.customerId) {
            await createNotification(
              payment.booking.customerId,
              NotificationType.BOOKING_CONFIRMED,
              'Booking Re-confirmed',
              `Your booking for "${payment.booking.slot.service.title}" has been re-confirmed after late payment.`
            )
          }

          await createNotification(
            payment.booking.vendorId,
            NotificationType.BOOKING_CONFIRMED,
            'Booking Re-confirmed',
            `A booking for your service "${payment.booking.slot.service.title}" has been re-confirmed after late payment.`
          )

          logInfo('Booking re-confirmed after late payment', { paymentId: payment.id, bookingId: payment.bookingId })
          return NextResponse.json({ received: true, bookingStatus: 'CONFIRMED', reConfirmed: true })
        }
      }

      await autoRefundDeposit(payment.id, payment.bookingId, 'Slot no longer available for late payment')
      return NextResponse.json({ received: true, autoRefunded: true })
    }

    await getPrisma().bookingPayment.update({
      where: { id: payment.id },
      data: { status: 'PAID', paidAt: new Date() },
    })

    const bookingMode = payment.booking.service?.bookingMode ?? 'INSTANT'
    const newBookingStatus = bookingMode === 'REQUEST' ? 'PENDING' : 'CONFIRMED'

    await getPrisma().booking.update({
      where: { id: payment.bookingId },
      data: {
        status: newBookingStatus as any,
        ...(newBookingStatus === 'CONFIRMED' ? { confirmedAt: new Date() } : {}),
      },
    })

    if (payment.booking.customerId) {
      await createNotification(
        payment.booking.customerId,
        NotificationType.BOOKING_CONFIRMED,
        newBookingStatus === 'CONFIRMED' ? 'Booking Confirmed' : 'Booking Request Received',
        newBookingStatus === 'CONFIRMED'
          ? `Your booking for "${payment.booking.slot.service.title}" has been confirmed. Payment received.`
          : `Your booking request for "${payment.booking.slot.service.title}" has been received. Awaiting vendor confirmation.`
      )
    }

    await createNotification(
      payment.booking.vendorId,
      NotificationType.BOOKING_CONFIRMED,
      newBookingStatus === 'CONFIRMED' ? 'Booking Confirmed' : 'New Booking Request',
      newBookingStatus === 'CONFIRMED'
        ? `A booking for your service "${payment.booking.slot.service.title}" has been confirmed and paid.`
        : `A new booking request for your service "${payment.booking.slot.service.title}" requires your confirmation.`
    )

    logInfo('Booking payment processed', { paymentId: payment.id, bookingId: payment.bookingId, status: newBookingStatus })
    return NextResponse.json({ received: true, bookingStatus: newBookingStatus })
  } catch (error) {
    logError('Error processing booking webhook', error instanceof Error ? error : new Error(String(error)))
    return NextResponse.json({ received: true })
  }
}