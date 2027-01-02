import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { getBookings } from '@/lib/booking'
import { getBookingsQuerySchema } from '@/lib/booking/validation'
import { getVendorContext } from '@/lib/booking/vendor-context'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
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

    if (payload.role !== 'VENDOR' && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden: vendor access required' }, { status: 403 })
    }

    const url = new URL(request.url)
    const query = Object.fromEntries(url.searchParams.entries())

    const parseResult = getBookingsQuerySchema.safeParse(query)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid query parameters', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { vendorId, storeId, serviceId, status, startAtFrom, startAtTo, page, limit } = parseResult.data

    let resolvedVendorId = vendorId
    let resolvedStoreId = storeId

    if (payload.role === 'VENDOR') {
      const vendorContext = await getVendorContext(payload.userId)
      if (!vendorContext) {
        perf.markPrismaEnd(prismaPerfStart)
        perf.log()
        return NextResponse.json({ error: 'Store not found for this vendor' }, { status: 404 })
      }
      resolvedVendorId = payload.userId
      resolvedStoreId = vendorContext.storeId
    }

    const where: Record<string, unknown> = {}
    if (resolvedVendorId) where.vendorId = resolvedVendorId
    if (resolvedStoreId) where.storeId = resolvedStoreId
    if (serviceId) where.serviceId = serviceId
    if (status) where.status = { in: status.split(',') }
    if (startAtFrom || startAtTo) {
      const startAt: { gte?: Date; lte?: Date } = {}
      if (startAtFrom) startAt.gte = new Date(startAtFrom)
      if (startAtTo) startAt.lte = new Date(startAtTo)
      where.startAt = startAt
    }

    const [bookings, total] = await Promise.all([
      getPrisma().booking.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { startAt: 'asc' },
        include: {
          slot: { select: { id: true, startAt: true, endAt: true, price: true, currency: true } },
          service: { select: { id: true, title: true, slug: true, thumbnail: true } },
          customer: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
          vendor: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
          store: { select: { id: true, name: true, slug: true } },
          payments: { select: { id: true, amount: true, currency: true, status: true, reference: true, paystackRef: true, method: true, paidAt: true } },
        },
      }),
      getPrisma().booking.count({ where }),
    ])

    perf.markPrismaEnd(prismaPerfStart)

    const totalPages = Math.ceil(total / limit)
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
    console.error('Error fetching vendor bookings:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
