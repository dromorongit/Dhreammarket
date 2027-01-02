import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { verifyPaystackPayment } from '@/lib/paystack'
import { getBookingPaymentByReference } from '@/lib/booking/payments'
import { settleBookingPayment } from '@/lib/booking/settle-payment'
import { verifyPaymentSchema } from '@/lib/booking/validation'
import { rateLimit } from '@/lib/rate-limit'

interface RouteParams {
  params: { id: string }
}

// Response consumers:
// - GET/POST /api/bookings/[id]/payment: no in-app client caller; exercised by
//   unit tests and possibly external/mobile clients.
// - GET /api/bookings/[id]/payment-status: polled by
//   app/bookings/[id]/payment-return/page.tsx.
//
// Customer/vendor emails must never be leaked in these responses.
function sanitizeEmails(obj: any): any {
  if (!obj) return obj
  const out = { ...obj }
  const booking = out.booking ?? out
  if (booking.customer) booking.customer = { ...booking.customer, email: undefined }
  if (booking.vendor) booking.vendor = { ...booking.vendor, email: undefined }
  if (out.booking) out.booking = booking
  return out
}

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: RouteParams) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params
    const url = new URL(request.url)
    const reference = url.searchParams.get('reference')

    if (!reference) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Reference is required' }, { status: 400 })
    }

    const parseResult = verifyPaymentSchema.safeParse({ reference })
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid reference', details: parseResult.error.flatten() }, { status: 400 })
    }

    const token = request.cookies.get('token')?.value
    if (!token) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    const rateLimitCheck = rateLimit('payment-get', payload.userId)(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    const payment = await getBookingPaymentByReference(reference, perf)

    if (!payment) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
    }

    const isCustomer = payment.booking.customerId === payload.userId
    const isVendor = payment.booking.vendorId === payload.userId
    const isAdmin = payload.role === 'ADMIN' || payload.role === 'SUPER_ADMIN'

    if (!isCustomer && !isVendor && !isAdmin) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ payment: sanitizeEmails(payment) })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching payment:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params

    const token = request.cookies.get('token')?.value
    if (!token) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    const rateLimitCheck = rateLimit('booking-payment', payload.userId)(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    const body = await request.json()
    const parseResult = verifyPaymentSchema.safeParse(body)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { reference } = parseResult.data

    const payment = await getBookingPaymentByReference(reference, perf)

    if (!payment) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
    }

    if (!payment.booking || payment.booking.id !== id) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
    }

    const isCustomer = payment.booking.customerId === payload.userId
    const isAdmin = payload.role === 'ADMIN' || payload.role === 'SUPER_ADMIN'

    if (!isCustomer && !isAdmin) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    let paystackResponse
    try {
      paystackResponse = await verifyPaystackPayment(payment.paystackRef || reference)
    } catch (error) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      console.error('Error verifying payment with Paystack:', error)
      return NextResponse.json({ error: 'Payment verification failed' }, { status: 500 })
    }

    const result = await settleBookingPayment(reference, paystackResponse, perf)
    if (!result.settled) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: result.error || 'Payment settlement failed' }, { status: 500 })
    }

    const settledPayment = await getBookingPaymentByReference(reference, perf)
    const settledBooking = settledPayment?.booking ?? result.booking ?? null

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({
      payment: sanitizeEmails(settledPayment ?? result.payment),
      booking: sanitizeEmails(settledBooking),
    })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error verifying payment:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
