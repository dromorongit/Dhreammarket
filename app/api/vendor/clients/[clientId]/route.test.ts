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

const findClientMock = vi.hoisted(() => vi.fn(() => null))
vi.mock('@/lib/vendor/clients', () => ({
  findClient: findClientMock,
}))

import { getPrisma } from '@/lib/prisma'
import { GET } from '@/app/api/vendor/clients/[clientId]/route'
const mockGetPrisma = vi.mocked(getPrisma)

function buildRequest(clientId = 'c1', token = 'token_vendor') {
  return new NextRequest(`http://localhost/api/vendor/clients/${clientId}`, {
    method: 'GET',
    headers: { cookie: `token=${token}` },
  })
}

function callGet(clientId = 'c1', token = 'token_vendor') {
  return GET(buildRequest(clientId, token), { params: { clientId } })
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
  findClientMock.mockReturnValue(null)
})

describe('GET /api/vendor/clients/[clientId]', () => {
  it('fetches bookings scoped to the logged-in vendor store only', async () => {
    findClientMock.mockReturnValue({
      summary: {
        id: 'c1',
        name: 'Ada',
        phone: '',
        rawPhone: null,
        visits: 1,
        lastVisit: null,
        totalSpent: 50,
        noShows: 0,
      },
      bookings: [],
    })

    const res = await callGet('c1')
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.client.id).toBe('c1')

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

  it('returns 404 when the vendor has no store', async () => {
    prismaMock.storeFindUnique.mockResolvedValue(null)
    const res = await callGet('c1')
    expect(res.status).toBe(404)
  })

  it('returns 404 when the client does not exist', async () => {
    findClientMock.mockReturnValue(null)
    const res = await callGet('missing')
    expect(res.status).toBe(404)
  })

  it('returns 403 when not authenticated', async () => {
    verifyTokenMock.mockResolvedValue({ authenticated: false })
    const res = await callGet('c1')
    expect(res.status).toBe(403)
  })
})
