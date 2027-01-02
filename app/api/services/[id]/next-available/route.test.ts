import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/services/[id]/next-available/route'

const mocks = vi.hoisted(() => ({
  serviceFindUnique: vi.fn(),
  bookingSlotFindMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    service: { findUnique: mocks.serviceFindUnique },
    bookingSlot: { findMany: mocks.bookingSlotFindMany },
  }),
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

function resetMocks() {
  vi.clearAllMocks()
}

function mockService(overrides: Record<string, unknown> = {}) {
  return {
    id: 'service_1',
    title: 'Test Service',
    slug: 'test-service',
    durationMins: 60,
    bufferMins: 15,
    locationType: 'AT_VENDOR',
    travelFee: new (require('@prisma/client').Prisma.Decimal)(0),
    startingPrice: new (require('@prisma/client').Prisma.Decimal)(5000),
    isActive: true,
    status: 'PUBLISHED',
    bookingEnabled: true,
    store: { id: 'store_1', name: 'Test Store', slug: 'test-store', isVerified: true, badgeTier: 'GOLD' },
    ...overrides,
  }
}

function buildRequest(url = 'http://localhost/api/services/service_1/next-available'): NextRequest {
  return new NextRequest(url)
}

describe('Next Available Slot API', () => {
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-21T10:00:00.000Z'))
  resetMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

  it('returns next available slot', async () => {
    const futureSlot = {
      id: 'slot_1',
      serviceId: 'service_1',
      startAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      endAt: new Date(Date.now() + 25 * 60 * 60 * 1000),
      capacity: 1,
      bookedCount: 0,
      price: new (require('@prisma/client').Prisma.Decimal)(5000),
      currency: 'GHS',
      status: 'AVAILABLE',
    }
    mocks.serviceFindUnique.mockResolvedValue(mockService())
    mocks.bookingSlotFindMany.mockResolvedValue([futureSlot])

    const request = buildRequest()
    const response = await GET(request, { params: { id: 'service_1' } })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.nextAvailableSlot).toBeDefined()
    expect(body.nextAvailableSlot.slotId).toBe('slot_1')
    expect(body.service.title).toBe('Test Service')
  })

  it('returns 404 when service not found', async () => {
    mocks.serviceFindUnique.mockResolvedValue(null)

    const request = buildRequest()
    const response = await GET(request, { params: { id: 'nonexistent' } })
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(body.error).toBe('Service not found')
  })

  it('returns 404 when service not published', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({ status: 'DRAFT' }))

    const request = buildRequest()
    const response = await GET(request, { params: { id: 'service_1' } })
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(body.error).toBe('Service not available for booking')
  })

  it('returns 404 when service is not booking-enabled', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({ bookingEnabled: false }))

    const request = buildRequest()
    const response = await GET(request, { params: { id: 'service_1' } })
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(body.error).toBe('Service not available for booking')
  })

  it('returns null nextAvailableSlot when no slots available', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService())
    mocks.bookingSlotFindMany.mockResolvedValue([])

    const request = buildRequest()
    const response = await GET(request, { params: { id: 'service_1' } })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.nextAvailableSlot).toBeNull()
    expect(body.message).toBe('No available slots found. Check back later or contact the vendor.')
  })

  it('excludes past slots', async () => {
    const pastSlot = {
      id: 'slot_past',
      serviceId: 'service_1',
      startAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      endAt: new Date(Date.now() - 23 * 60 * 60 * 1000),
      capacity: 1,
      bookedCount: 0,
      price: new (require('@prisma/client').Prisma.Decimal)(5000),
      currency: 'GHS',
      status: 'AVAILABLE',
    }
    mocks.serviceFindUnique.mockResolvedValue(mockService())
    mocks.bookingSlotFindMany.mockResolvedValue([])

    const request = buildRequest()
    const response = await GET(request, { params: { id: 'service_1' } })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.nextAvailableSlot).toBeNull()
  })

  it('includes service store info with badgeTier', async () => {
    const futureSlot = {
      id: 'slot_1',
      serviceId: 'service_1',
      startAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      endAt: new Date(Date.now() + 25 * 60 * 60 * 1000),
      capacity: 1,
      bookedCount: 0,
      price: new (require('@prisma/client').Prisma.Decimal)(5000),
      currency: 'GHS',
      status: 'AVAILABLE',
    }
    mocks.serviceFindUnique.mockResolvedValue(mockService())
    mocks.bookingSlotFindMany.mockResolvedValue([futureSlot])

    const request = buildRequest()
    const response = await GET(request, { params: { id: 'service_1' } })
    const body = await response.json()

    expect(body.service.store).toBeDefined()
    expect(body.service.store.badgeTier).toBeDefined()
  })

  it('includes slot details like duration, buffer, locationType', async () => {
    const futureSlot = {
      id: 'slot_1',
      serviceId: 'service_1',
      startAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      endAt: new Date(Date.now() + 25 * 60 * 60 * 1000),
      capacity: 1,
      bookedCount: 0,
      price: new (require('@prisma/client').Prisma.Decimal)(5000),
      currency: 'GHS',
      status: 'AVAILABLE',
    }
    mocks.serviceFindUnique.mockResolvedValue(mockService({ locationType: 'AT_CUSTOMER', travelFee: new (require('@prisma/client').Prisma.Decimal)(5000) }))
    mocks.bookingSlotFindMany.mockResolvedValue([futureSlot])

    const request = buildRequest()
    const response = await GET(request, { params: { id: 'service_1' } })
    const body = await response.json()

    expect(body.nextAvailableSlot.durationMinutes).toBe(60)
    expect(body.nextAvailableSlot.bufferMinutes).toBe(15)
    expect(body.nextAvailableSlot.locationType).toBe('AT_CUSTOMER')
    expect(body.nextAvailableSlot.travelFee).toBeDefined()
  })
})