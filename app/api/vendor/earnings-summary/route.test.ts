import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { verifyToken } from '@/lib/auth-middleware'
import { isVendorOnboarded } from '@/lib/onboarding'
import { getDisputeWindowHours } from '@/lib/feature-flags'
import { getPayoutEligibleBookings } from '@/lib/booking/payouts'

const mockPrisma = {
  store: {
    findUnique: vi.fn(),
  },
  booking: {
    aggregate: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
  },
  vendorPayout: {
    aggregate: vi.fn(),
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

vi.mock('@/lib/feature-flags', () => ({
  getDisputeWindowHours: vi.fn().mockReturnValue(24),
}))

vi.mock('@/lib/booking/payouts', () => ({
  getPayoutEligibleBookings: vi.fn().mockResolvedValue([]),
}))

const { GET } = await import('@/app/api/vendor/earnings-summary/route')

function buildRequest(url = 'http://localhost/api/vendor/earnings-summary') {
  return new NextRequest(url, {
    method: 'GET',
    headers: { cookie: 'token=valid-token' },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(verifyToken).mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
  vi.mocked(isVendorOnboarded).mockResolvedValue(true)
  vi.mocked(getPayoutEligibleBookings).mockResolvedValue([])
  mockPrisma.store.findUnique.mockResolvedValue({ id: 'store-1', userId: 'vendor-1' })
  mockPrisma.booking.aggregate.mockResolvedValue({ _sum: { totalAmount: 0 } })
  mockPrisma.vendorPayout.aggregate.mockResolvedValue({ _sum: { amount: 0 } })
  mockPrisma.booking.findMany.mockResolvedValue([])
  mockPrisma.booking.count.mockResolvedValue(0)
})

afterEach(() => {
  vi.resetAllMocks()
})

describe('GET /api/vendor/earnings-summary', () => {
  it('paidOut includes order, NULL, and booking payout rows (current aggregate behavior)', async () => {
    // order payout (bookingIds: null), empty bookingIds row, booking payouts (non-empty bookingIds)
    mockPrisma.vendorPayout.aggregate.mockResolvedValue({
      _sum: { amount: 425 },
    })

    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    // 100 + 50 + 200 + 75 = 425 (decimalToNumber returns raw number here)
    expect(body.summary.paidOut).toBe(425)
    expect(mockPrisma.vendorPayout.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { storeId: 'store-1', status: 'PAID' } })
    )
  })

  it('rejects unauthenticated request', async () => {
    vi.mocked(verifyToken).mockResolvedValue({ authenticated: false })
    const res = await GET(new NextRequest('http://localhost/api/vendor/earnings-summary', {
      method: 'GET',
    }))
    expect(res.status).toBe(401)
  })

  it('returns zero summary when no store', async () => {
    mockPrisma.store.findUnique.mockResolvedValue(null)
    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.summary.paidOut).toBe(0)
    expect(body.summary.onlinePaid).toBe(0)
    expect(body.summary.offlineRecorded).toBe(0)
  })
})
