import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { verifyPaystackPayment } from '@/lib/paystack'
import { pesewasToGhs } from '@/lib/booking/types'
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
      include: {
        payments: { where: { status: { in: ['PENDING', 'PAID'] } }, take: 1 },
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

    const payment = booking.payments[0]
    if (!payment) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ status: 'NO_PAYMENT', bookingStatus: booking.status })
    }

    if (payment.status === 'PAID') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ status: 'PAID', bookingStatus: booking.status, paidAt: payment.paidAt })
    }

    const paystackResponse = await verifyPaystackPayment(payment.paystackRef || payment.reference)
    const paymentStatus = paystackResponse.data.status

    if (paymentStatus === 'success') {
      const verifiedAmount = pesewasToGhs(paystackResponse.data.amount)
      const verifiedCurrency = paystackResponse.data.currency

      if (!verifiedAmount.equals(payment.amount) || verifiedCurrency !== payment.currency) {
        perf.markPrismaEnd(prismaPerfStart)
        perf.log()
        return NextResponse.json({ status: 'AMOUNT_MISMATCH', bookingStatus: booking.status })
      }

      await getPrisma().bookingPayment.update({
        where: { id: payment.id },
        data: { status: 'PAID', paidAt: new Date() },
      })

      const bookingMode = (booking.policySnapshot as any)?.bookingMode ?? 'INSTANT'
      const newBookingStatus = bookingMode === 'REQUEST' ? 'PENDING' : 'CONFIRMED'

      await getPrisma().booking.update({
        where: { id: booking.id },
        data: {
          status: newBookingStatus as any,
          ...(newBookingStatus === 'CONFIRMED' ? { confirmedAt: new Date() } : {}),
        },
      })

      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ status: 'PAID', bookingStatus: newBookingStatus, paidAt: new Date() })
    }

    if (['failed', 'abandoned', 'cancelled'].includes(paymentStatus)) {
      await getPrisma().bookingPayment.update({
        where: { id: payment.id },
        data: { status: 'FAILED' },
      })

      await getPrisma().booking.update({
        where: { id: booking.id },
        data: { status: 'CANCELLED', cancelledAt: new Date(), cancellationReason: `Payment ${paymentStatus}` },
      })

      await getPrisma().bookingSlot.update({
        where: { id: booking.slotId },
        data: { bookedCount: { decrement: booking.quantity }, status: 'AVAILABLE' },
      })

      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ status: paymentStatus.toUpperCase(), bookingStatus: 'CANCELLED' })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ status: paymentStatus.toUpperCase(), bookingStatus: booking.status })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error checking payment status:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
