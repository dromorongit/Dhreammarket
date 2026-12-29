import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'

const mockPrisma = {
  store: {
    findMany: vi.fn(),
    count: vi.fn(),
  },
  vendorPayout: {
    groupBy: vi.fn(),
  },
  orderItem: {
    findMany: vi.fn(),
  },
}

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => mockPrisma,
}))

vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(),
}))

const { GET } = await import('@/app/api/admin/vendors/route')

function buildRequest(url = 'http://localhost/api/admin/vendors') {
  return new NextRequest(url, {
    method: 'GET',
    headers: { cookie: 'token=valid-token' },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(requireAdmin).mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' })
  vi.mocked(rateLimit).mockReturnValue(() => ({ success: true, response: null }))
  mockPrisma.store.findMany.mockResolvedValue([
    {
      id: 'store-1',
      name: 'Store 1',
      description: null,
      isVerified: true,
      isFeatured: false,
      badgeTier: null,
      featuredUntil: null,
      location: null,
      mainPhoneNumber: null,
      userId: 'vendor-1',
      user: {
        id: 'vendor-1',
        email: 'vendor@test.com',
        role: 'VENDOR',
        createdAt: new Date(),
      },
      products: [{ id: 'prod-1' }],
      _count: { products: 1 },
    },
  ])
  mockPrisma.store.count.mockResolvedValue(1)
  mockPrisma.vendorPayout.groupBy.mockResolvedValue([])
  mockPrisma.orderItem.findMany.mockResolvedValue([])
})

afterEach(() => {
  vi.resetAllMocks()
})

describe('GET /api/admin/vendors', () => {
  it('totalPayouts includes order, NULL, and booking payout rows (current groupBy behavior)', async () => {
    mockPrisma.vendorPayout.groupBy.mockResolvedValue([
      { vendorId: 'vendor-1', _sum: { amount: 425 } },
    ])

    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.vendors).toHaveLength(1)
    expect(body.vendors[0].totalPayouts).toBe(425)
    expect(mockPrisma.vendorPayout.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['vendorId'],
        where: { vendorId: { in: ['vendor-1'] }, status: 'PAID' },
      })
    )
  })

  it('rejects non-admin request', async () => {
    vi.mocked(requireAdmin).mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    )
    const res = await GET(buildRequest())
    expect(res.status).toBe(403)
  })

  it('returns empty vendors list when no stores', async () => {
    mockPrisma.store.findMany.mockResolvedValue([])
    mockPrisma.store.count.mockResolvedValue(0)
    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.vendors).toEqual([])
    expect(body.pagination.total).toBe(0)
  })
})
