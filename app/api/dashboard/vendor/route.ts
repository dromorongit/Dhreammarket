import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { SALE_ORDER_FILTER } from '@/lib/order-sale-filter'
import { ONLINE_SALE_ORDER_FILTER } from '@/lib/order-source'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    const store = await getPrisma().store.findUnique({
      where: { userId: payload.userId },
      select: { id: true },
    })

    if (!store) {
      return NextResponse.json({ error: 'Store not found' }, { status: 404 })
    }

    const [revenue, orderCountAll, bookings, topProducts, topServices, couponUsages, followers, analytics] = await Promise.all([
      // Money fields exclude manual orders (platform money flow).
      getPrisma().orderItem.aggregate({
        where: {
          product: { storeId: store.id },
          order: { ...ONLINE_SALE_ORDER_FILTER },
        },
        _sum: { grossAmount: true, netAmount: true, vendorEarnings: true },
      }),
      // Order count includes manual orders (vendor's own sales analytics).
      // Manual orders only count when paymentStatus = PAID.
      getPrisma().orderItem.count({
        where: {
          product: { storeId: store.id },
          order: {
            OR: [
              { ...SALE_ORDER_FILTER },
              { source: 'MANUAL', paymentStatus: 'PAID' },
            ],
          },
        },
      }),
      getPrisma().serviceRequest.aggregate({
        where: { vendorId: payload.userId },
        _count: { id: true },
      }),
      getPrisma().product.findMany({
        where: { storeId: store.id },
        select: { id: true, name: true, salesCount: true, averageRating: true },
        orderBy: { salesCount: 'desc' },
        take: 5,
      }),
      getPrisma().service.findMany({
        where: { vendorId: payload.userId },
        select: { id: true, title: true },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      getPrisma().couponUsage.findMany({
        where: { userId: payload.userId },
        select: { couponId: true, usedAt: true },
        orderBy: { usedAt: 'desc' },
        take: 10,
      }),
      getPrisma().vendorFollow.count({ where: { vendorId: store.id } }),
      getPrisma().vendorAnalytics.findMany({
        where: { vendorId: payload.userId },
        orderBy: { date: 'desc' },
        take: 30,
      }),
    ])

    // Reliability and active penalties are non-critical: read them with a safe
    // fallback so a failure there never breaks the whole dashboard response.
    let reliability = null
    try {
      reliability = await getPrisma().vendorReliability.findUnique({
        where: { storeId: store.id },
      })
    } catch {
      reliability = null
    }

    let activePenalties: Array<{
      id: string
      type: string
      note: string | null
      createdAt: Date
      booking: {
        id: string
        service: { title: string } | null
        startAt: Date
        status: string
      } | null
    }> = []
    try {
      activePenalties = await getPrisma().vendorPenalty.findMany({
        where: { storeId: store.id, status: 'ACTIVE' },
        include: {
          booking: {
            select: { id: true, service: { select: { title: true } }, startAt: true, status: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      })
    } catch {
      activePenalties = []
    }

    return NextResponse.json({
      revenue: {
        gross: revenue._sum.grossAmount || 0,
        net: revenue._sum.netAmount || 0,
        earnings: revenue._sum.vendorEarnings || 0,
        orderCount: orderCountAll,
      },
      bookings: { count: bookings._count.id },
      topProducts,
      topServices,
      couponUsages,
      followerCount: followers,
      analytics,
      reliability,
      activePenalties,
    })
  } catch (error) {
    console.error('Error fetching vendor dashboard:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}