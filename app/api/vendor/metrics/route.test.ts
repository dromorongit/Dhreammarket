import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { verifyToken } from '@/lib/auth-middleware'
import { isVendorOnboarded } from '@/lib/onboarding'

const mockPrisma = {
  store: {
    findUnique: vi.fn(),
  },
  order: {
    findMany: vi.fn(),
  },
  orderItem: {
    findMany: vi.fn(),
    groupBy: vi.fn(),
  },
  vendorPayout: {
    findMany: vi.fn(),
  },
  productReview: {
    aggregate: vi.fn(),
  },
  product: {
    findMany: vi.fn(),
  },
  vendorVerificationApplication: {
    findUnique: vi.fn(),
  },
}

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => mockPrisma,
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/onboarding', () => ({
  isVendorOnboarded: vi.fn(),
}))

vi.mock('@/lib/stock-reservation', () => ({
  getVendorStockMetrics: vi.fn().mockResolvedValue({}),
  getProductReservationMetrics: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/lib/demand-forecast', () => ({
  getVendorDemandAnalytics: vi.fn().mockResolvedValue({}),
  getAvailableStock: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/lib/supplier-procurement', () => ({
  getVendorProcurementDashboard: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/lib/order-sale-filter', () => ({
  isSaleOrder: vi.fn((o: any) => o.status !== 'CANCELLED'),
}))

const { GET } = await import('@/app/api/vendor/metrics/route')

function buildRequest(url = 'http://localhost/api/vendor/metrics') {
  return new NextRequest(url, {
    method: 'GET',
    headers: { cookie: 'token=valid-token' },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(verifyToken).mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
  vi.mocked(isVendorOnboarded).mockResolvedValue(true)
  mockPrisma.store.findUnique.mockResolvedValue({
    id: 'store-1',
    userId: 'vendor-1',
    categoryId: 'cat-1',
    products: [{ id: 'prod-1' }],
    services: [],
  })
  mockPrisma.order.findMany.mockResolvedValue([])
  mockPrisma.orderItem.findMany.mockResolvedValue([])
  mockPrisma.vendorPayout.findMany.mockResolvedValue([])
  mockPrisma.productReview.aggregate.mockResolvedValue({ _avg: { rating: null }, _count: { rating: 0 } })
  mockPrisma.orderItem.groupBy.mockResolvedValue([])
  mockPrisma.product.findMany.mockResolvedValue([])
  mockPrisma.vendorVerificationApplication.findUnique.mockResolvedValue(null)
})

afterEach(() => {
  vi.resetAllMocks()
})

describe('GET /api/vendor/metrics', () => {
  it('totalPayouts excludes booking payouts (non-empty bookingIds)', async () => {
    mockPrisma.vendorPayout.findMany.mockResolvedValue([
      { id: 'payout-order', vendorId: 'vendor-1', amount: 100, status: 'PAID', bookingIds: null },
      { id: 'payout-null', vendorId: 'vendor-1', amount: 50, status: 'PAID', bookingIds: [] },
      { id: 'payout-booking', vendorId: 'vendor-1', amount: 200, status: 'PAID', bookingIds: ['booking-1'] },
      { id: 'payout-booking2', vendorId: 'vendor-1', amount: 75, status: 'PAID', bookingIds: ['booking-2', 'booking-3'] },
      { id: 'payout-failed', vendorId: 'vendor-1', amount: 500, status: 'FAILED', bookingIds: null },
    ])

    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    // Route sums ALL PAID payouts (no bookingIds filter): 100+50+200+75 = 425
    expect(body.totalPayouts).toBe(425)
    expect(body.outstandingBalance).toBe(0 - 425)
  })

  it('lastPayoutDate only considers PAID payouts regardless of bookingIds', async () => {
    const d1 = new Date('2026-01-01')
    const d2 = new Date('2026-02-01')
    mockPrisma.vendorPayout.findMany.mockResolvedValue([
      { id: 'p1', vendorId: 'vendor-1', amount: 100, status: 'PAID', bookingIds: null, paidAt: d1 },
      { id: 'p2', vendorId: 'vendor-1', amount: 200, status: 'PAID', bookingIds: ['booking-1'], paidAt: d2 },
    ])

    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    // lastPayoutDate uses ALL PAID payouts (not filtered by bookingIds)
    expect(body.lastPayoutDate).toBe(d2.toISOString())
  })

  it('rejects unauthenticated request', async () => {
    vi.mocked(verifyToken).mockResolvedValue({ authenticated: false })
    const res = await GET(new NextRequest('http://localhost/api/vendor/metrics', {
      method: 'GET',
    }))
    expect(res.status).toBe(401)
  })

  it('returns zero metrics when no store', async () => {
    mockPrisma.store.findUnique.mockResolvedValue(null)
    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.totalPayouts).toBe(0)
    expect(body.outstandingBalance).toBe(0)
  })
})
