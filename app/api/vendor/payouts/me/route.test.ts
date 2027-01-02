import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { verifyToken } from '@/lib/auth-middleware'
import { isVendorOnboarded } from '@/lib/onboarding'
import { getVendorDeductionSummary } from '@/lib/ledger/vendor-deductions'

const mockPrisma = {
  store: {
    findUnique: vi.fn(),
  },
  vendorPayout: {
    findMany: vi.fn(),
    count: vi.fn(),
  },
  booking: {
    findMany: vi.fn(),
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

vi.mock('@/lib/ledger/vendor-deductions', () => ({
  getVendorDeductionSummary: vi.fn(),
}))

const { GET } = await import('@/app/api/vendor/payouts/me/route')

function buildRequest(url = 'http://localhost/api/vendor/payouts/me') {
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
  })
  mockPrisma.vendorPayout.findMany.mockResolvedValue([])
  mockPrisma.vendorPayout.count.mockResolvedValue(0)
  mockPrisma.booking.findMany.mockResolvedValue([])
  vi.mocked(getVendorDeductionSummary).mockResolvedValue({
    available: 0,
    totalDeductions: 0,
    deductions: [],
    mode: 'ledger',
  })
})

afterEach(() => {
  vi.resetAllMocks()
})

describe('GET /api/vendor/payouts/me', () => {
  it('rejects unauthenticated request with 403', async () => {
    vi.mocked(verifyToken).mockResolvedValue({ authenticated: false })
    const res = await GET(buildRequest())
    expect(res.status).toBe(403)
  })

  it('filters payouts by the caller storeId', async () => {
    mockPrisma.vendorPayout.findMany.mockResolvedValue([
      {
        id: 'payout-1',
        storeId: 'store-1',
        amount: 100,
        status: 'PAID',
        bookingIds: null,
        paidAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ])
    mockPrisma.vendorPayout.count.mockResolvedValue(1)

    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    expect(mockPrisma.vendorPayout.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { storeId: 'store-1' } })
    )
  })

  it('attaches bookings to payouts, NULL bookingIds row yields empty bookings', async () => {
    mockPrisma.vendorPayout.findMany.mockResolvedValue([
      {
        id: 'payout-null',
        storeId: 'store-1',
        amount: 100,
        status: 'PAID',
        bookingIds: null,
        paidAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'payout-booking',
        storeId: 'store-1',
        amount: 200,
        status: 'PAID',
        bookingIds: ['booking-1'],
        paidAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ])
    mockPrisma.vendorPayout.count.mockResolvedValue(2)
    mockPrisma.booking.findMany.mockResolvedValue([
      {
        id: 'booking-1',
        serviceId: 'svc-1',
        startAt: new Date(),
        totalAmount: 200,
        currency: 'GHS',
        status: 'COMPLETED',
        guestName: 'John Doe',
        guestPhone: '0240000000',
        service: { id: 'svc-1', title: 'Haircut' },
        customer: {
          id: 'cust-1',
          profile: { firstName: 'Jane', lastName: 'Doe', phone: '0241111111' },
        },
      },
    ])

    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.payouts).toHaveLength(2)
    // NULL bookingIds row: no bookings attached
    expect(body.payouts[0].bookings).toEqual([])
    // bookingIds: ['booking-1'] row: booking attached
    expect(body.payouts[1].bookings).toHaveLength(1)
    expect(body.payouts[1].bookings[0].id).toBe('booking-1')
    expect(mockPrisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['booking-1'] } } })
    )
  })

  it('returns empty payouts when no store', async () => {
    mockPrisma.store.findUnique.mockResolvedValue(null)
    const res = await GET(buildRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.payouts).toEqual([])
    expect(body.summary.totalPaid).toBe(0)
  })

  it('returns 403 when vendor not onboarded', async () => {
    vi.mocked(isVendorOnboarded).mockResolvedValue(false)
    const res = await GET(buildRequest())
    expect(res.status).toBe(403)
  })
})
