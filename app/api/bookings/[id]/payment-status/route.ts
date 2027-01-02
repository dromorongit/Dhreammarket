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
        serviceId: true,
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
          select: { id: true, status: true, reference: true, paystackRef: true, paidAt: true, unapplied: true, amount: true },
        })
      : await getPrisma().bookingPayment.findFirst({
          where: { bookingId: booking.id, status: { in: ['PENDING', 'PAID'] } },
          orderBy: { createdAt: 'desc' },
          select: { id: true, status: true, reference: true, paystackRef: true, paidAt: true, unapplied: true, amount: true },
        })

    if (!payment) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ status: 'NO_PAYMENT', bookingStatus: booking.status })
    }

    if (payment.status === 'PAID') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      const payload = {
        status: payment.unapplied ? 'REVIEW' : 'PAID',
        bookingStatus: booking.status,
        paidAt: payment.paidAt,
        amount: payment.amount?.toString() ?? null,
        serviceId: booking.serviceId,
      }
      return NextResponse.json(payload)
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
      select: { status: true, serviceId: true },
    })
    const freshPayment = await getPrisma().bookingPayment.findUnique({
      where: { id: payment.id },
      select: { status: true, paidAt: true, unapplied: true, amount: true },
    })

    const bookingStatus = freshBooking?.status ?? booking.status
    const paidAt = freshPayment?.paidAt ?? null
    const unapplied = Boolean(freshPayment?.unapplied)
    const paystackStatus = String(paystackResponse.data.status ?? '').toUpperCase()
    const amount = freshPayment?.amount?.toString() ?? null
    const serviceId = freshBooking?.serviceId ?? booking.serviceId

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()

    const base = { bookingStatus, paidAt, amount, serviceId }

    if (unapplied || result.action === 'PAID_UNAPPLIED') {
      return NextResponse.json({ status: 'REVIEW', ...base })
    }
    if (freshPayment?.status === 'PAID') {
      return NextResponse.json({ status: 'PAID', ...base })
    }
    if (['FAILED', 'ABANDONED', 'CANCELLED'].includes(paystackStatus)) {
      return NextResponse.json({ status: paystackStatus, ...base })
    }
    return NextResponse.json({ status: paystackStatus || 'PENDING', ...base })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error checking payment status:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
