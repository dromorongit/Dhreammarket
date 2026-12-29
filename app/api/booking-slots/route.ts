import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { createBookingSlot, getBookingSlots, getBookingSlotById, updateBookingSlot, cancelBookingSlot, getAvailableSlots, pesewasToGhs } from '@/lib/booking'
import { createSlotSchema, updateSlotSchema, getSlotsQuerySchema } from '@/lib/booking/validation'
import { Prisma, BookingSlotStatus } from '@prisma/client'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const rateLimitCheck = rateLimit('booking-slots')(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    const url = new URL(request.url)
    const query = Object.fromEntries(url.searchParams.entries())

    const parseResult = getSlotsQuerySchema.safeParse(query)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid query parameters', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { serviceId, vendorId, storeId, status, startAtFrom, startAtTo, page, limit } = parseResult.data

    const where: Prisma.BookingSlotWhereInput = {}

    if (serviceId) where.serviceId = serviceId
    if (vendorId) where.vendorId = vendorId
    if (storeId) where.storeId = storeId
    if (status) where.status = { in: status.split(',') as BookingSlotStatus[] }
    if (startAtFrom || startAtTo) {
      where.startAt = {}
      if (startAtFrom) where.startAt.gte = new Date(startAtFrom)
      if (startAtTo) where.startAt.lte = new Date(startAtTo)
    }

    const token = request.cookies.get('token')?.value
    if (token) {
      const outcome = await verifyToken(token)
      if (outcome.authenticated) {
        const payload = outcome
        if (payload.role === 'VENDOR') {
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
        } else if (payload.role === 'CUSTOMER') {
          where.status = 'AVAILABLE'
        }
      }
    }

    const skip = (page - 1) * limit

    const [slots, total] = await Promise.all([
      getPrisma().bookingSlot.findMany({
        where,
        skip,
        take: limit,
        orderBy: { startAt: 'asc' },
        include: {
          service: { select: { id: true, title: true, slug: true, thumbnail: true, startingPrice: true } },
          store: { select: { id: true, name: true, slug: true, isVerified: true } },
          vendor: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true, avatar: true } } } },
        },
      }),
      getPrisma().bookingSlot.count({ where }),
    ])

    perf.markPrismaEnd(prismaPerfStart)

    const totalPages = Math.ceil(total / limit)

    const response = NextResponse.json({
      slots,
      pagination: { page, limit, total, totalPages },
    })
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
    response.headers.set('Pragma', 'no-cache')
    perf.log()
    return response
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching booking slots:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const rateLimitCheck = rateLimit('booking-slots')(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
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

    if (payload.role !== 'VENDOR' && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden: Only vendors can create slots' }, { status: 403 })
    }

    const body = await request.json()
    const parseResult = createSlotSchema.safeParse(body)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { serviceId, startAt, endAt, capacity, price, currency, recurrenceRule, recurrenceEndAt } = parseResult.data

    const service = await getPrisma().service.findUnique({
      where: { id: serviceId },
      include: { store: { select: { id: true, userId: true } } },
    })

    if (!service) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Service not found' }, { status: 404 })
    }

    if (service.store.userId !== payload.userId && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden: Not the service vendor' }, { status: 403 })
    }

    const { slot, error } = await createBookingSlot({
      serviceId,
      vendorId: service.store.userId,
      storeId: service.store.id,
      startAt: new Date(startAt),
      endAt: new Date(endAt),
      capacity,
      price: pesewasToGhs(price),
      currency,
      recurrenceRule,
      recurrenceEndAt: recurrenceEndAt ? new Date(recurrenceEndAt) : undefined,
    }, perf)

    if (error) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error }, { status: 400 })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ slot }, { status: 201 })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error creating booking slot:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}