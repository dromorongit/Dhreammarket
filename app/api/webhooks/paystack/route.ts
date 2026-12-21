import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { handleOrderWebhook } from '@/lib/webhooks/order-webhook-handler'
import { handleBookingWebhook } from '@/lib/booking/payments-webhook'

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

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
  const signature = request.headers.get('x-paystack-signature')
  const body = await request.text()

  if (!verifyPaystackSignature(body, signature ?? undefined)) {
    console.error('[Paystack Webhook] Invalid signature - rejecting webhook')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let parsedBody: { event?: string; data?: Record<string, any> }
  try {
    parsedBody = JSON.parse(body)
  } catch {
    console.error('[Paystack Webhook] Unparseable webhook body')
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const event = parsedBody.event
  const data = parsedBody.data
  const reference = data?.reference ?? data?.transaction_reference ?? data?.transaction?.reference

  if (!reference) {
    console.error('[Paystack Webhook] Missing reference in webhook', { event })
    return NextResponse.json({ error: 'Missing reference' }, { status: 400 })
  }

  const metadata = data?.metadata ?? {}
  const metadataType = metadata?.type
  const isBookingByMetadata = metadataType === 'booking'
  const isBookingByReference = reference.startsWith('BKG_')

  if (isBookingByMetadata || isBookingByReference) {
    return handleBookingWebhook(body, signature ?? undefined, parsedBody)
  }

  return handleOrderWebhook(body, signature ?? undefined)
}
