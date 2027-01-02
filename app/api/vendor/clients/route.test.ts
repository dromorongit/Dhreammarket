import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const verifyTokenMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: verifyTokenMock,
}))

const prismaMock = vi.hoisted(() => ({
  storeFindUnique: vi.fn(),
  bookingFindMany: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => ({
    store: { findUnique: prismaMock.storeFindUnique },
    booking: { findMany: prismaMock.bookingFindMany },
  })),
}))

const isVendorOnboardedMock = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/onboarding', () => ({
  isVendorOnboarded: isVendorOnboardedMock,
}))

const aggregateClientsMock = vi.hoisted(() => vi.fn(() => []))
vi.mock('@/lib/vendor/clients', () => ({
  aggregateClients: aggregateClientsMock,
  findClient: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
import { GET } from '@/app/api/vendor/clients/route'
const mockGetPrisma = vi.mocked(getPrisma)

function buildRequest(searchParams: Record<string, string> = {}, token = 'token_vendor') {
  const url = new URL('http://localhost/api/vendor/clients')
  Object.entries(searchParams).forEach(([key, value]) => url.searchParams.set(key, value))
  return new NextRequest(url.toString(), {
    method: 'GET',
    headers: { cookie: `token=${token}` },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPrisma.mockReturnValue({
    store: { findUnique: prismaMock.storeFindUnique },
    booking: { findMany: prismaMock.bookingFindMany },
  } as any)
  verifyTokenMock.mockResolvedValue({ authenticated: true, userId: 'vendor_1', role: 'VENDOR' })
  isVendorOnboardedMock.mockResolvedValue(true)
  prismaMock.storeFindUnique.mockResolvedValue({ id: 'store_1' })
  prismaMock.bookingFindMany.mockResolvedValue([])
  aggregateClientsMock.mockReturnValue([])
})

describe('GET /api/vendor/clients', () => {
  it('queries bookings scoped to the logged-in vendor store only', async () => {
    const bookings = [
      {
        id: 'b1',
        storeId: 'store_1',
        status: 'COMPLETED',
        totalAmount: '50.00',
        currency: 'GHS',
        startAt: new Date().toISOString(),
        guestName: 'Ada',
        guestPhone: null,
        customer: null,
      },
    ]
    prismaMock.bookingFindMany.mockResolvedValue(bookings)
    aggregateClientsMock.mockReturnValue([
      { id: 'c1', name: 'Ada', phone: '', rawPhone: null, visits: 1, lastVisit: null, totalSpent: 50, noShows: 0 },
    ])

    const res = await GET(buildRequest())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.clients).toHaveLength(1)

    // The store is resolved from the logged-in vendor's userId.
    expect(prismaMock.storeFindUnique).toHaveBeenCalledWith({
      where: { userId: 'vendor_1' },
      select: { id: true },
    })

    // Bookings are fetched only for that store.
    expect(prismaMock.bookingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { storeId: 'store_1' } })
    )

    // Never another vendor's store.
    expect(prismaMock.bookingFindMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { storeId: 'store_other' } })
    )
  })

  it('returns an empty client list when the vendor has no store', async () => {
    prismaMock.storeFindUnique.mockResolvedValue(null)

    const res = await GET(buildRequest())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.clients).toEqual([])
    expect(prismaMock.bookingFindMany).not.toHaveBeenCalled()
  })

  it('returns 403 when not authenticated', async () => {
    verifyTokenMock.mockResolvedValue({ authenticated: false, reason: 'session_expired' })

    const res = await GET(buildRequest())
    expect(res.status).toBe(403)
  })

  it('returns 403 when the vendor is not onboarded', async () => {
    isVendorOnboardedMock.mockResolvedValue(false)

    const res = await GET(buildRequest())
    expect(res.status).toBe(403)
  })
})
