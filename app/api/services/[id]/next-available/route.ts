import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { PerformanceLogger } from '@/lib/performance'
import { pesewasToGhs } from '@/lib/booking/types'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string }
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params

    const service = await getPrisma().service.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        slug: true,
        durationMins: true,
        bufferMins: true,
        locationType: true,
        travelFee: true,
        startingPrice: true,
        isActive: true,
        status: true,
        bookingEnabled: true,
        store: { select: { id: true, name: true, slug: true, isVerified: true, badgeTier: true } },
      },
    })

    if (!service) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Service not found' }, { status: 404 })
    }

    if (!service.isActive || service.status !== 'PUBLISHED') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Service not available for booking' }, { status: 404 })
    }

    if (!service.bookingEnabled) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Service not available for booking' }, { status: 404 })
    }

    const now = new Date()

    const slots = await getPrisma().bookingSlot.findMany({
      where: {
        serviceId: service.id,
        status: 'AVAILABLE',
        startAt: { gte: now },
      },
      orderBy: { startAt: 'asc' },
      take: 10,
    })

    perf.markPrismaEnd(prismaPerfStart)

    const availableSlot = slots.find((s) => s.bookedCount < s.capacity)

    if (!availableSlot) {
      const response = NextResponse.json({
        service: {
          id: service.id,
          title: service.title,
          slug: service.slug,
          store: service.store
            ? { ...service.store, badgeTier: service.store.isVerified ? service.store.badgeTier : null }
            : null,
        },
        nextAvailableSlot: null,
        message: 'No available slots found. Check back later or contact the vendor.',
      })
      response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
      response.headers.set('Pragma', 'no-cache')
      perf.log()
      return response
    }

    const slot = availableSlot

    const response = NextResponse.json({
      service: {
        id: service.id,
        title: service.title,
        slug: service.slug,
        store: service.store
          ? { ...service.store, badgeTier: service.store.isVerified ? service.store.badgeTier : null }
          : null,
      },
      nextAvailableSlot: {
        slotId: slot.id,
        startAt: slot.startAt,
        endAt: slot.endAt,
        capacity: slot.capacity,
        bookedCount: slot.bookedCount,
        availableCount: slot.capacity - slot.bookedCount,
        price: slot.price,
        currency: slot.currency,
        durationMinutes: service.durationMins,
        bufferMinutes: service.bufferMins,
        locationType: service.locationType,
        travelFee: service.travelFee,
      },
    })
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
    response.headers.set('Pragma', 'no-cache')
    perf.log()
    return response
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching next available slot:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json(
      { error: 'Internal server error', ...(process.env.NODE_ENV === 'development' ? { details: errorMessage } : {}) },
      { status: 500 }
    )
  }
}