import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => (request: any) => ({ success: true })),
}))

vi.mock('@/lib/booking/payouts', () => ({
  getPayoutEligibleBookings: vi.fn(),
  pesewasToGhsDisplay: vi.fn((p: number) => p / 100),
}))

import { requireAdmin } from '@/lib/adminAuth'
import { getPayoutEligibleBookings } from '@/lib/booking/payouts'

const mockRequireAdmin = vi.mocked(requireAdmin)
const mockGetPayoutEligibleBookings = vi.mocked(getPayoutEligibleBookings)

function requestWith(url: string) {
  return { url } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
  mockGetPayoutEligibleBookings.mockResolvedValue([
    { id: 'b-1', storeId: 'store-1', vendorId: 'vendor-1', payoutPesewas: 990000, currency: 'GHS', completedAt: new Date() },
    { id: 'b-2', storeId: 'store-1', vendorId: 'vendor-1', payoutPesewas: 500000, currency: 'GHS', completedAt: new Date() },
  ])
})

describe('GET /api/admin/payouts/preview (eligible bookings + per-vendor total)', () => {
  it('403 when not an admin', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const { GET } = await import('@/app/api/admin/payouts/preview/route')
    const res = await GET(requestWith('http://localhost/api/admin/payouts/preview?vendorId=vendor-1'))
    expect(res.status).toBe(403)
  })

  it('400 when vendorId is missing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const { GET } = await import('@/app/api/admin/payouts/preview/route')
    const res = await GET(requestWith('http://localhost/api/admin/payouts/preview'))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('vendorId is required')
  })

  it('200 returns eligible bookings with per-vendor total', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const { GET } = await import('@/app/api/admin/payouts/preview/route')
    const res = await GET(requestWith('http://localhost/api/admin/payouts/preview?vendorId=vendor-1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.vendorId).toBe('vendor-1')
    expect(body.bookingCount).toBe(2)
    expect(body.totalPesewas).toBe(1490000)
    expect(body.total).toBe(14900)
    expect(body.bookings).toHaveLength(2)
    expect(mockGetPayoutEligibleBookings).toHaveBeenCalledWith('vendor-1')
  })
})
