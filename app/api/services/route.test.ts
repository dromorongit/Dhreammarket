import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/services/route'

const serviceFindMany = vi.fn()
const queryRaw = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    service: { findMany: serviceFindMany },
    $queryRaw: queryRaw,
  }),
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
})

function buildRequest(url = 'http://localhost/api/services'): NextRequest {
  return new NextRequest(url)
}

async function call(url = 'http://localhost/api/services') {
  const response = await GET(buildRequest(url))
  return { status: response.status, body: await response.json() }
}

describe('Services API', () => {
  it('applies category, vendor, and price filters to the where clause', async () => {
    serviceFindMany.mockResolvedValue([])
    queryRaw.mockResolvedValue([])

    await call('http://localhost/api/services?categoryId=cat_1&vendorId=vendor_1&minPrice=10&maxPrice=100')

    const where = serviceFindMany.mock.calls[0][0].where
    expect(where.categoryId).toBe('cat_1')
    expect(where.vendorId).toBe('vendor_1')
    expect(where.startingPrice).toEqual({ gte: 10, lte: 100 })
    expect(where.status).toBe('PUBLISHED')
    expect(where.isActive).toBe(true)
  })

  it('applies search filter with OR conditions', async () => {
    serviceFindMany.mockResolvedValue([])
    queryRaw.mockResolvedValue([])

    await call('http://localhost/api/services?search=plumbing')

    const where = serviceFindMany.mock.calls[0][0].where
    expect(Array.isArray(where.OR)).toBe(true)
    expect(where.OR.length).toBeGreaterThan(0)
  })

  it('paginates with page and limit', async () => {
    serviceFindMany.mockResolvedValue([])
    queryRaw.mockResolvedValue([])

    await call('http://localhost/api/services?page=3&limit=12')

    const callArgs = serviceFindMany.mock.calls[0][0]
    expect(callArgs.skip).toBe(24)
    expect(callArgs.take).toBe(12)
  })

  it('computes nextAvailableSlot via parameterized raw query', async () => {
    const now = new Date('2026-12-21T10:00:00.000Z')
    const futureSlotStart = new Date('2026-12-22T10:00:00.000Z')
    serviceFindMany.mockResolvedValue([
      { id: 'service_1', title: 'Svc', startingPrice: { toString: () => '5000' }, travelFee: { toString: () => '0' }, bookingEnabled: true, store: { isVerified: true, badgeTier: 'GOLD' }, images: [], _count: { bookingSlots: 0 } },
    ])
    queryRaw.mockResolvedValue([
      { serviceId: 'service_1', startAt: futureSlotStart },
    ])

    const { status, body } = await call('http://localhost/api/services?sortBy=nextAvailableSlot')

    expect(status).toBe(200)
    const rawCall = queryRaw.mock.calls[0]
    expect(Array.isArray(rawCall[0])).toBe(true)
    const sql = String(rawCall[0])
    expect(sql).toContain('booking_slots')
    expect(sql).toContain('DISTINCT ON')
    expect(body.services[0].nextAvailableSlot).toBeDefined()
  })

  it('returns empty page when no services exist', async () => {
    serviceFindMany.mockResolvedValue([])
    queryRaw.mockResolvedValue([])

    const { status, body } = await call()

    expect(status).toBe(200)
    expect(body.services).toEqual([])
    expect(body.pagination.total).toBe(0)
    expect(body.pagination.totalPages).toBe(0)
  })

  it('returns services without nextAvailableSlot when no open slots exist', async () => {
    serviceFindMany.mockResolvedValue([
      { id: 'service_1', title: 'Svc', startingPrice: { toString: () => '5000' }, travelFee: { toString: () => '0' }, bookingEnabled: true, store: { isVerified: true, badgeTier: 'GOLD' }, images: [], _count: { bookingSlots: 0 } },
    ])
    queryRaw.mockResolvedValue([])

    const { status, body } = await call()

    expect(status).toBe(200)
    expect(body.services[0].nextAvailableSlot).toBeNull()
  })

  it('excludes services with bookingEnabled false from filters but still lists them', async () => {
    serviceFindMany.mockResolvedValue([
      { id: 'service_1', title: 'Svc', startingPrice: { toString: () => '5000' }, travelFee: { toString: () => '0' }, bookingEnabled: false, store: { isVerified: true, badgeTier: 'GOLD' }, images: [], _count: { bookingSlots: 0 } },
    ])
    queryRaw.mockResolvedValue([])

    const { status, body } = await call('http://localhost/api/services?bookingEnabled=true')

    expect(status).toBe(200)
    expect(body.services.length).toBe(1)
  })
})
