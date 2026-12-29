import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { verifyBookingPayment, getBookingPaymentByReference } from '@/lib/booking/payments'
import { verifyPaymentSchema } from '@/lib/booking/validation'
import { rateLimit } from '@/lib/rate-limit'

interface RouteParams {
  params: { id: string }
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
    return NextResponse.json({ payment })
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

    const { payment: verifiedPayment, booking, error } = await verifyBookingPayment(reference, perf)

    if (error) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error }, { status: 400 })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ payment: verifiedPayment, booking })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error verifying payment:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}