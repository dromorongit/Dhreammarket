import { NextResponse } from 'next/server'
import crypto from 'crypto'
import { getPrisma } from '@/lib/prisma'
import { verifyPaystackPayment } from '@/lib/paystack'
import { logInfo, logError } from '@/lib/logger'
import { settleBookingPayment } from './settle-payment'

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

  // Booking refunds are manual at launch. Webhooks only log; they change no
  // amounts, no payment status, no booking status, and release no slots.
  logInfo('[Booking Refund Webhook] Refund webhook received (no action)', {
    event,
    transactionReference,
    data,
  })

  return NextResponse.json({ received: true, reconciled: 0 })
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

    // Look up the payment by reference first. An unknown reference is
    // acknowledged (200) so Paystack doesn't retry, before any Paystack call.
    const payment = await getPrisma().bookingPayment.findUnique({
      where: { reference },
    })
    if (!payment) {
      return NextResponse.json({ received: true })
    }

    let paystackResponse
    try {
      paystackResponse = await verifyPaystackPayment(payment.paystackRef || reference)
    } catch (error) {
      logError('[Booking Webhook] Paystack verify failed', error, { reference })
      return NextResponse.json({ error: 'Payment verification failed' }, { status: 500 })
    }

    const result = await settleBookingPayment(reference, paystackResponse)
    if (!result.settled) {
      if (result.error === 'Payment not found') {
        return NextResponse.json({ received: true })
      }
      logError('[Booking Webhook] Settlement failed', new Error(result.error ?? 'Unknown settlement error'), { reference })
      return NextResponse.json({ error: 'Settlement failed' }, { status: 500 })
    }

    const bookingStatus =
      result.action === 'PAID_AND_CONFIRMED' || result.action === 'RETAKEN_AND_CONFIRMED'
        ? 'CONFIRMED'
        : result.action === 'PAID_ONLY'
          ? 'PENDING'
          : result.action === 'CANCELLED_AND_RELEASED'
            ? 'CANCELLED'
            : result.booking?.status

    return NextResponse.json({
      received: true,
      bookingStatus,
      settled: result.action,
      ...(result.action === 'RETAKEN_AND_CONFIRMED' ? { reConfirmed: true } : {}),
    })
  } catch (error) {
    logError('Error processing booking webhook', error instanceof Error ? error : new Error(String(error)))
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 })
  }
}
