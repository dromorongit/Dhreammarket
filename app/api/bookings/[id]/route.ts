import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { getBookingById, confirmBooking, cancelBooking, completeBooking, markNoShow } from '@/lib/booking'
import { getAllowedActions, getActorFromRole } from '@/lib/booking/state-machine'
import { cancelBookingSchema } from '@/lib/booking/validation'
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

    const booking = await getBookingById(id, perf)

    if (!booking) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    const isCustomer = booking.customerId === payload.userId
    const isVendor = booking.vendorId === payload.userId
    const isAdmin = payload.role === 'ADMIN' || payload.role === 'SUPER_ADMIN'

    if (!isCustomer && !isVendor && !isAdmin) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const actor = getActorFromRole(payload.role)
    const allowedActions = getAllowedActions(
      {
        status: booking.status,
        source: booking.source,
        bookingMode: booking.service?.bookingMode,
        startAt: booking.startAt,
        checkedInAt: booking.checkedInAt,
        completedAt: booking.completedAt,
        noShowAt: booking.noShowAt,
        payments: booking.payments,
        slot: booking.slot ? { startAt: booking.slot.startAt } : undefined,
      },
      actor
    )

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ booking, allowedActions })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching booking:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest, { params }: RouteParams) {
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

    const rateLimitCheck = rateLimit('booking-patch', payload.userId)(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    const body = await request.json()
    const { action, ...data } = body

    const booking = await getBookingById(id, perf)
    if (!booking) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    let result: { booking: any; error?: string } = { booking: null, error: 'Invalid action' }

    switch (action) {
      case 'confirm': {
        if (payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
          result = { booking: null, error: 'Forbidden' }
        } else {
          result = await confirmBooking(id, perf)
        }
        break
      }
      case 'cancel': {
        const parseResult = cancelBookingSchema.safeParse(data)
        if (!parseResult.success) {
          result = { booking: null, error: 'Invalid input' }
        } else {
          result = await cancelBooking(id, payload.userId, payload.role, parseResult.data.reason, perf)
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
      case 'no-show': {
        if (booking.vendorId !== payload.userId && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
          result = { booking: null, error: 'Forbidden' }
        } else {
          result = await markNoShow(id, booking.vendorId, perf)
        }
        break
      }
      default:
        result = { booking: null, error: 'Invalid action' }
    }

    if (result.error) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: result.error }, { status: 400 })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ booking: result.booking })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error updating booking:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}