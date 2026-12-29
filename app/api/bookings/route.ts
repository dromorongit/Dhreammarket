import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { createBooking, getBookings, getBookingById } from '@/lib/booking'
import { createBookingSchema, getBookingsQuerySchema } from '@/lib/booking/validation'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const url = new URL(request.url)
    const query = Object.fromEntries(url.searchParams.entries())

    const parseResult = getBookingsQuerySchema.safeParse(query)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid query parameters', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { customerId, vendorId, storeId, serviceId, status, page, limit } = parseResult.data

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

    const where: Record<string, unknown> = {}

    if (payload.role === 'CUSTOMER') {
      where.customerId = payload.userId
    } else if (payload.role === 'VENDOR') {
      const store = await getPrisma().store.findUnique({
        where: { userId: payload.userId },
      })
      if (store) {
        where.OR = [
          { vendorId: payload.userId },
          { storeId: store.id },
        ]
      } else {
        where.vendorId = payload.userId
      }
    } else if (payload.role === 'ADMIN' || payload.role === 'SUPER_ADMIN') {
      if (customerId) where.customerId = customerId
      if (vendorId) where.vendorId = vendorId
      if (storeId) where.storeId = storeId
      if (serviceId) where.serviceId = serviceId
    }

    if (status) where.status = { in: status.split(',') }

    const { bookings, total, totalPages } = await getBookings({ ...where, page, limit }, perf)

    perf.markPrismaEnd(prismaPerfStart)

    const response = NextResponse.json({
      bookings,
      pagination: { page, limit, total, totalPages },
    })
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
    response.headers.set('Pragma', 'no-cache')
    perf.log()
    return response
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching bookings:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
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

    const rateLimitCheck = rateLimit('booking-create', payload.userId)(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    if (payload.role !== 'CUSTOMER') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden: Only customers can create bookings' }, { status: 403 })
    }

    const body = await request.json()
    const parseResult = createBookingSchema.safeParse(body)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { slotId, quantity, guestPhone, guestName, customerAddress, sourceProductId } = parseResult.data

    const { booking, payment, error } = await createBooking(
      { slotId, customerId: payload.userId, quantity, guestPhone, guestName, customerAddress, sourceProductId },
      perf
    )

    if (error) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error }, { status: 400 })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ booking, payment }, { status: 201 })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error creating booking:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}