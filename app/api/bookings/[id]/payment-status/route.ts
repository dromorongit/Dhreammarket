import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { verifyPaystackPayment } from '@/lib/paystack'
import { settleBookingPayment } from '@/lib/booking/settle-payment'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params
    const url = new URL(request.url)
    const reference = url.searchParams.get('reference')?.trim() || null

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

    const rateLimitCheck = rateLimit('payment-status', payload.userId)(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    const booking = await getPrisma().booking.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        customerId: true,
        vendorId: true,
      },
    })

    if (!booking) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    if (booking.customerId !== payload.userId && booking.vendorId !== payload.userId && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const payment = reference
      ? await getPrisma().bookingPayment.findFirst({
          where: { reference, bookingId: booking.id },
          select: { id: true, status: true, reference: true, paystackRef: true, paidAt: true, unapplied: true },
        })
      : await getPrisma().bookingPayment.findFirst({
          where: { bookingId: booking.id, status: { in: ['PENDING', 'PAID'] } },
          orderBy: { createdAt: 'desc' },
          select: { id: true, status: true, reference: true, paystackRef: true, paidAt: true, unapplied: true },
        })

    if (!payment) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ status: 'NO_PAYMENT', bookingStatus: booking.status })
    }

    if (payment.status === 'PAID') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      if (payment.unapplied) {
        return NextResponse.json({ status: 'REVIEW', bookingStatus: booking.status, paidAt: payment.paidAt })
      }
      return NextResponse.json({ status: 'PAID', bookingStatus: booking.status, paidAt: payment.paidAt })
    }

    const paystackResponse = await verifyPaystackPayment(payment.paystackRef || payment.reference)
    const result = await settleBookingPayment(payment.reference, paystackResponse, perf)

    if (!result.settled) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: result.error || 'Payment settlement failed' }, { status: 500 })
    }

    const freshBooking = await getPrisma().booking.findUnique({
      where: { id: booking.id },
      select: { status: true },
    })
    const freshPayment = await getPrisma().bookingPayment.findUnique({
      where: { id: payment.id },
      select: { status: true, paidAt: true, unapplied: true },
    })

    const bookingStatus = freshBooking?.status ?? booking.status
    const paidAt = freshPayment?.paidAt ?? null
    const unapplied = Boolean(freshPayment?.unapplied)
    const paystackStatus = String(paystackResponse.data.status ?? '').toUpperCase()

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()

    if (unapplied || result.action === 'PAID_UNAPPLIED') {
      return NextResponse.json({ status: 'REVIEW', bookingStatus, paidAt })
    }
    if (freshPayment?.status === 'PAID') {
      return NextResponse.json({ status: 'PAID', bookingStatus, paidAt })
    }
    if (['FAILED', 'ABANDONED', 'CANCELLED'].includes(paystackStatus)) {
      return NextResponse.json({ status: paystackStatus, bookingStatus })
    }
    return NextResponse.json({ status: paystackStatus || 'PENDING', bookingStatus })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error checking payment status:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
