import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { PerformanceLogger } from '@/lib/performance'
import { Prisma } from '@prisma/client'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()
  try {
    const url = new URL(request.url)
    const page = Math.max(parseInt(url.searchParams.get('page') || '1', 10), 1)
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '24', 10), 1), 100)
    const categoryId = url.searchParams.get('categoryId')
    const vendorId = url.searchParams.get('vendorId')
    const pricingType = url.searchParams.get('pricingType')
    const availabilityStatus = url.searchParams.get('availabilityStatus')
    const deliveryType = url.searchParams.get('deliveryType')
    const locationType = url.searchParams.get('locationType')
    const minPrice = url.searchParams.get('minPrice')
    const maxPrice = url.searchParams.get('maxPrice')
    const search = url.searchParams.get('search')
    const isFeatured = url.searchParams.get('isFeatured')
    const location = url.searchParams.get('location')
    const availableSoon = url.searchParams.get('availableSoon') // 'today' | 'this-week'
    const sortBy = url.searchParams.get('sortBy') || 'createdAt'
    const sortOrder = url.searchParams.get('sortOrder') || 'desc'

    const where: Record<string, unknown> = {
      status: 'PUBLISHED',
      isActive: true,
    }

    if (isFeatured !== null) {
      where.isFeatured = isFeatured === 'true'
    }

    if (categoryId) {
      where.categoryId = categoryId
      where.category = { isActive: true }
    }

    if (vendorId) {
      where.vendorId = vendorId
    }

    if (pricingType) {
      where.pricingType = pricingType
    }

    if (availabilityStatus) {
      where.availabilityStatus = availabilityStatus
    }

    if (deliveryType) {
      where.deliveryType = deliveryType
    }

    if (locationType) {
      where.locationType = locationType
    }

    if (minPrice !== null) {
      const minPriceNum = parseFloat(minPrice)
      if (isNaN(minPriceNum) || minPriceNum < 0) {
        return NextResponse.json({ error: 'Invalid minPrice' }, { status: 400 })
      }
      where.startingPrice = { ...(where.startingPrice as Record<string, unknown> ?? {}), gte: minPriceNum }
    }

    if (maxPrice !== null) {
      const maxPriceNum = parseFloat(maxPrice)
      if (isNaN(maxPriceNum) || maxPriceNum < 0) {
        return NextResponse.json({ error: 'Invalid maxPrice' }, { status: 400 })
      }
      where.startingPrice = { ...(where.startingPrice as Record<string, unknown> ?? {}), lte: maxPriceNum }
    }

    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { shortDescription: { contains: search, mode: 'insensitive' } },
        { tags: { hasSome: [search] } },
      ]
    }

    // Location filter: match store city/area (store.location, store.address) and service area text (service.serviceArea)
    if (location) {
      const locSearch = { contains: location, mode: 'insensitive' as const }
      where.OR = where.OR ? [...(where.OR as Array<Record<string, unknown>>)] : []
      ;(where.OR as Array<Record<string, unknown>>).push(
        { store: { location: locSearch } },
        { store: { address: locSearch } },
        { serviceArea: locSearch }
      )
    }

    let orderBy: Record<string, string> | Array<Record<string, string>>
    switch (sortBy) {
      case 'price-low':
        orderBy = { startingPrice: sortOrder }
        break
      case 'price-high':
        orderBy = { startingPrice: sortOrder === 'asc' ? 'desc' : 'asc' }
        break
      case 'oldest':
        orderBy = { createdAt: sortOrder === 'asc' ? 'desc' : 'asc' }
        break
      case 'alphabetical':
        orderBy = { title: sortOrder }
        break
      case 'featured':
        orderBy = [{ isFeatured: 'desc' }, { createdAt: 'desc' }]
        break
      case 'newest':
      default:
        orderBy = { createdAt: sortOrder }
        break
    }

    // NOTE: 'nextAvailableSlot' cannot be a Prisma orderBy (it is computed per row
    // from booking_slots), so we fetch an unfiltered page and sort in memory below.

    // 'availableSoon' and 'nextAvailableSlot' require computing per-service slots,
    // so fetch a bounded unfiltered window (not just the current page) and filter/sort
    // in memory, then paginate the result. Ordinary browsing stays fully paginated in SQL.
    const needsWindow = availableSoon === 'today' || availableSoon === 'this-week' || sortBy === 'nextAvailableSlot'
    const windowCap = 300
    const fetchLimit = needsWindow ? windowCap : limit
    const skip = needsWindow ? 0 : (page - 1) * limit

    const servicesPromise = getPrisma().service.findMany({
        where,
        skip,
        take: fetchLimit,
        orderBy,
        select: {
          id: true,
          slug: true,
          title: true,
          shortDescription: true,
          description: true,
          startingPrice: true,
          pricingType: true,
          thumbnail: true,
          tags: true,
          isFeatured: true,
          status: true,
          locationType: true,
          serviceArea: true,
          bookingEnabled: true,
          bookingMode: true,
          durationMins: true,
          createdAt: true,
          store: {
            select: {
              id: true,
              name: true,
              slug: true,
              isVerified: true,
              logo: true,
              badgeTier: true,
              averageRating: true,
              reviewCount: true,
              location: true,
              address: true,
            },
          },
          category: {
            select: {
              id: true,
              name: true,
              slug: true,
            },
          },
          images: {
            orderBy: {
              displayOrder: 'asc',
            },
            select: {
              id: true,
              imageUrl: true,
              displayOrder: true,
            },
          },
          _count: {
            select: {
              bookingSlots: {
                where: {
                  status: 'AVAILABLE',
                  startAt: { gte: new Date() },
                },
              },
            },
          },
        },
      })
    const services = await servicesPromise
    perf.markPrismaEnd(prismaPerfStart)

    const serviceIds = services.map((s) => s.id)

    // Next available slot per service using ONE batch query (not N+1): the earliest
    // future slot that still has free capacity.
    const nextSlots = serviceIds.length
      ? await getPrisma().$queryRaw<{ serviceId: string; startAt: Date }[]>`
          SELECT DISTINCT ON (bs."serviceId")
            bs."serviceId" AS "serviceId",
            bs."startAt" AS "startAt"
          FROM "booking_slots" bs
          WHERE bs."serviceId" = ANY(${Prisma.join(serviceIds)})
            AND bs.status = 'AVAILABLE'
            AND bs."startAt" > now()
            AND bs."bookedCount" < bs."capacity"
          ORDER BY bs."serviceId" ASC, bs."startAt" ASC
        `
      : []

    const nextSlotByService = new Map<string, Date | null>()
    for (const ns of nextSlots) {
      if (!nextSlotByService.has(ns.serviceId)) {
        nextSlotByService.set(ns.serviceId, ns.startAt)
      }
    }

    // availableSoon filter: keep only services with a future open slot within today or this week
    let filteredServices = services
    if (availableSoon === 'today' || availableSoon === 'this-week') {
      const now = new Date()
      const startOfToday = new Date(now)
      startOfToday.setHours(0, 0, 0, 0)
      const endOfWeek = new Date(now)
      endOfWeek.setDate(now.getDate() + 7)
      endOfWeek.setHours(23, 59, 59, 999)

      const cutoff = availableSoon === 'today' ? startOfToday : endOfWeek
      filteredServices = services.filter((s) => {
        const slot = nextSlotByService.get(s.id)
        if (!slot) return false
        const slotTime = new Date(slot)
        return slotTime >= startOfToday && slotTime <= cutoff
      })
    }

    // Sort by next available slot when requested (computed, not a DB column).
    if (sortBy === 'nextAvailableSlot') {
      filteredServices = [...filteredServices].sort((a, b) => {
        const av = nextSlotByService.get(a.id)
        const bv = nextSlotByService.get(b.id)
        // Services without a future slot go last regardless of direction.
        if (!av && !bv) return 0
        if (!av) return 1
        if (!bv) return -1
        return sortOrder === 'asc'
          ? av.getTime() - bv.getTime()
          : bv.getTime() - av.getTime()
      })
    }

    const paginated = needsWindow ? filteredServices.slice(skip, skip + limit) : filteredServices
    const totalPages = Math.ceil(filteredServices.length / limit)

    const servicesPublic = paginated.map((s) => {
      const nextAvailableSlot = nextSlotByService.get(s.id) ?? null
      return {
        ...s,
        nextAvailableSlot,
        store: s.store
          ? {
              ...s.store,
              badgeTier: s.store.isVerified ? s.store.badgeTier : null,
            }
          : s.store,
      }
    })

    const response = NextResponse.json({
      services: servicesPublic,
      pagination: { page, limit, total: filteredServices.length, totalPages },
    })
    response.headers.set('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=300, max-age=30')
    perf.log()
    return response
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching services:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json(
      { error: 'Internal server error', ...(process.env.NODE_ENV === 'development' ? { details: errorMessage } : {}) },
      { status: 500 }
    )
  }
}
