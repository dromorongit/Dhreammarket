import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { initializePaystackPayment, isPaystackConfigured } from '@/lib/paystack'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import crypto from 'crypto'
import { ghsToPesewas } from '@/lib/booking/types'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params

    if (!isPaystackConfigured()) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json(
        { error: 'Payment system not configured. Please contact support.' },
        { status: 500 }
      )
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

    const rateLimitCheck = rateLimit('booking-pay', payload.userId)(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    const booking = await getPrisma().booking.findUnique({
      where: { id },
      include: {
        slot: { select: { service: { select: { title: true } } } },
        customer: { select: { id: true, email: true } },
        vendor: { select: { id: true } },
        payments: { where: { status: { in: ['PENDING', 'PAID'] } }, take: 1 },
      },
    })

    if (!booking) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    if (booking.customerId !== payload.userId && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (booking.status !== 'PENDING') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking is not in pending status' }, { status: 400 })
    }

    const depositAmount = booking.depositAmount
    if (depositAmount.isZero()) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'No deposit required for this booking' }, { status: 400 })
    }

    if (!booking.customer?.email) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking customer email not found' }, { status: 400 })
    }

    const existingPayment = booking.payments[0]
    if (existingPayment && existingPayment.status === 'PAID') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking already paid' }, { status: 400 })
    }

    // A PENDING payment already exists: reuse its checkout URL and never
    // initialize a second Paystack checkout for the same booking.
    if (existingPayment && existingPayment.status === 'PENDING') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({
        reference: existingPayment.reference,
        authorizationUrl: existingPayment.authorizationUrl,
        amount: depositAmount.toString(),
        currency: booking.currency,
      })
    }

    const reference = `PAY-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`

    const paystackResponse = await initializePaystackPayment(
      booking.customer.email,
      ghsToPesewas(depositAmount),
      reference,
      `${process.env.NEXT_PUBLIC_APP_URL}/bookings/${booking.id}`,
      {
        type: 'booking',
        bookingId: booking.id,
        slotId: booking.slotId,
        serviceId: booking.serviceId,
        customerId: booking.customerId,
        vendorId: booking.vendorId,
      }
    )

    if (existingPayment) {
      await getPrisma().bookingPayment.update({
        where: { id: existingPayment.id },
        data: {
          reference,
          paystackRef: paystackResponse.data.reference,
          authorizationUrl: paystackResponse.data.authorization_url,
          status: 'PENDING',
        },
      })
    } else {
      await getPrisma().bookingPayment.create({
        data: {
          bookingId: booking.id,
          type: 'DEPOSIT',
          amount: depositAmount,
          currency: booking.currency,
          status: 'PENDING',
          reference,
          paystackRef: paystackResponse.data.reference,
          authorizationUrl: paystackResponse.data.authorization_url,
        },
      })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()

    return NextResponse.json({
      reference,
      authorizationUrl: paystackResponse.data.authorization_url,
      amount: depositAmount.toString(),
      currency: booking.currency,
    })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error initializing booking payment:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
