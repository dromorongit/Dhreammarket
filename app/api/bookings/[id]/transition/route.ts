import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import {
  getBookingById,
  confirmBooking,
  cancelBooking,
  completeBooking,
  checkInBooking,
  markNoShow,
  rescheduleBooking,
  disputeBooking,
  refundBooking,
  declineBooking,
} from '@/lib/booking'
import { transitionBookingSchema } from '@/lib/booking/validation'
import { rateLimit } from '@/lib/rate-limit'

interface RouteParams {
  params: { id: string }
}

export const dynamic = 'force-dynamic'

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

    const rateLimitCheck = rateLimit('booking-transition', payload.userId)(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    const body = await request.json()
    const parseResult = transitionBookingSchema.safeParse(body)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { action, reason, description, newSlotId, preview } = parseResult.data

    const booking = await getBookingById(id, perf)
    if (!booking) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    let result: { booking: any; error?: string } = { booking: null, error: 'Invalid action' }

    switch (action) {
      case 'confirm': {
        const isAdmin = payload.role === 'ADMIN' || payload.role === 'SUPER_ADMIN'
        if (isAdmin) {
          result = await confirmBooking(id, perf)
        } else if (
          payload.role === 'VENDOR' &&
          booking.service?.bookingMode === 'REQUEST' &&
          booking.payments?.some((p) => p.status === 'PAID' && p.type === 'DEPOSIT')
        ) {
          result = await confirmBooking(id, perf)
        } else {
          result = { booking: null, error: 'Forbidden' }
        }
        break
      }
      case 'cancel': {
        if (preview) {
          result = await cancelBooking(id, payload.userId, payload.role, reason, perf, true)
        } else {
          result = await cancelBooking(id, payload.userId, payload.role, reason, perf)
        }
        break
      }
      case 'complete': {
        if (booking.vendorId !== payload.userId && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
          result = { booking: null, error: 'Forbidden' }
        } else {
          result = await completeBooking(id, booking.vendorId, perf)
        }
        break
      }
      case 'check-in': {
        if (booking.vendorId !== payload.userId && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
          result = { booking: null, error: 'Forbidden' }
        } else {
          result = await checkInBooking(id, booking.vendorId, perf)
        }
        break
      }
      case 'no-show': {
        if (booking.vendorId !== payload.userId && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
          result = { booking: null, error: 'Forbidden' }
        } else {
          result = await markNoShow(id, booking.vendorId, perf)
        }
        break
      }
      case 'reschedule': {
        if (!newSlotId) {
          result = { booking: null, error: 'newSlotId is required for reschedule' }
        } else {
          const isCustomer = booking.customerId === payload.userId
          const isVendor = booking.vendorId === payload.userId
          const isAdmin = payload.role === 'ADMIN' || payload.role === 'SUPER_ADMIN'
          if (!isCustomer && !isVendor && !isAdmin) {
            result = { booking: null, error: 'Forbidden' }
          } else {
            result = await rescheduleBooking(id, payload.userId, payload.role, newSlotId, perf)
          }
        }
        break
      }
      case 'dispute': {
        if (!reason) {
          result = { booking: null, error: 'reason is required for dispute' }
        } else if (booking.customerId !== payload.userId) {
          result = { booking: null, error: 'Forbidden: Only the customer can open a dispute' }
        } else {
          result = await disputeBooking(id, payload.userId, payload.role, reason, description, undefined, perf)
        }
        break
      }
      case 'refund': {
        if (payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
          result = { booking: null, error: 'Forbidden: Only admins can process refunds' }
        } else if (!reason) {
          result = { booking: null, error: 'reason is required for refund' }
        } else {
          result = await refundBooking(id, payload.userId, reason, perf)
        }
        break
      }
      case 'decline': {
        if (booking.vendorId !== payload.userId && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
          result = { booking: null, error: 'Forbidden: Only the vendor can decline this booking' }
        } else if (!reason) {
          result = { booking: null, error: 'reason is required for decline' }
        } else {
          result = await declineBooking(id, booking.vendorId, reason, perf)
        }
        break
      }
      default:
        result = { booking: null, error: 'Invalid action' }
    }

    if (result.error) {
      const status = result.error === 'Forbidden' || result.error?.startsWith('Forbidden') ? 403 : 409
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: result.error }, { status })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ booking: result.booking })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error transitioning booking:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}