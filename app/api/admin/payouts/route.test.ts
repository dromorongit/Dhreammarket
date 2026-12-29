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
  getPayoutEligibleBookings: vi.fn(async () => []),
  pesewasToGhsDisplay: (p: number) => p / 100,
}))

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { getPayoutEligibleBookings } from '@/lib/booking/payouts'
import { createAuditLog } from '@/lib/audit-log'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockGetPayoutEligibleBookings = vi.mocked(getPayoutEligibleBookings)
const mockCreateAuditLog = vi.mocked(createAuditLog)

const now = new Date('2026-12-21T12:00:00Z')

function eligibleBooking(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    storeId: 'store-1',
    vendorId: 'vendor-1',
    totalAmount: 100,
    currency: 'GHS',
    completedAt: now,
    onlinePaidPesewas: 1000000,
    refundedPesewas: 0,
    platformFeePesewas: 10000,
    payoutPesewas: 990000,
    payments: [],
    ...overrides,
  } as any
}

function requestWith(body: unknown) {
  return {
    url: 'http://localhost/api/admin/payouts',
    json: async () => body,
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
  mockGetPayoutEligibleBookings.mockResolvedValue([])
  vi.useFakeTimers().setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

function prismaWith(payouts: any[] = []) {
  const withItems = payouts.map((p) => ({ ...p, payoutItems: [] }))
  const vendorPayoutMocks = {
    findFirst: vi.fn(async ({ where }: any) => {
      const ids = Array.isArray(where.bookingIds)
        ? where.bookingIds
        : where.bookingIds?.hasSome || []
      return (
        withItems.find((p) => {
          const hasBookingId = (p.bookingIds || []).some((b: string) => ids.includes(b))
          if (!hasBookingId) return false
          if (where.status?.notIn) {
            return !where.status.notIn.includes(p.status)
          }
          return true
        }) || null
      )
    }),
    findMany: vi.fn(async ({ where }: any) => {
      let filtered = withItems
      if (where.vendorId) filtered = filtered.filter((p) => p.vendorId === where.vendorId)
      if (where.status) filtered = filtered.filter((p) => p.status === where.status)
      return filtered
    }),
    count: vi.fn(async ({ where }: any) => {
      let filtered = withItems
      if (where.vendorId) filtered = filtered.filter((p) => p.vendorId === where.vendorId)
      if (where.status) filtered = filtered.filter((p) => p.status === where.status)
      return filtered.length
    }),
    create: vi.fn(async ({ data }: any) => ({
      id: 'payout-1',
      vendorId: data.vendorId,
      storeId: data.storeId,
      amount: data.amount,
      status: data.status,
      reference: data.reference,
      note: data.note,
      bookingIds: data.bookingIds,
      paidAt: data.paidAt,
      paidBy: data.paidBy,
      createdAt: now,
    })),
    update: vi.fn(async ({ where, data }: any) => ({
      id: where.id,
      ...data,
    })),
  }
  mockGetPrisma.mockReturnValue({
    vendorPayout: vendorPayoutMocks,
    $transaction: vi.fn(async (fn: any) => fn({ vendorPayout: vendorPayoutMocks })),
  } as any)
}

describe('POST /api/admin/payouts (create batch)', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const { POST } = await import('@/app/api/admin/payouts/route')
    const res = await POST(requestWith({ vendorId: 'vendor-1', bookingIds: ['b-1'] }))
    expect(res.status).toBe(401)
  })

  it('403 when not an admin (create blocked, no write)', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const { POST } = await import('@/app/api/admin/payouts/route')
    const res = await POST(requestWith({ vendorId: 'vendor-1', bookingIds: ['b-1'] }))
    expect(res.status).toBe(403)
    expect(mockGetPayoutEligibleBookings).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
  })

  it('400 when vendorId or bookingIds missing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const { POST } = await import('@/app/api/admin/payouts/route')
    expect((await POST(requestWith({ bookingIds: ['b-1'] }))).status).toBe(400)
    expect((await POST(requestWith({ vendorId: 'vendor-1' }))).status).toBe(400)
  })

  it('409 when a booking is already in another payout (no double-payout)', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([{ id: 'payout-1', bookingIds: ['b-1'], status: 'PENDING' }])
    mockGetPayoutEligibleBookings.mockResolvedValue([eligibleBooking('b-1')])

    const { POST } = await import('@/app/api/admin/payouts/route')
    const res = await POST(requestWith({ vendorId: 'vendor-1', bookingIds: ['b-1'], note: 'batch' }))
    expect(res.status).toBe(409)
  })

  it('200 when conflicting payout is CANCELLED (cancelled payouts do not lock bookings)', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([{ id: 'payout-1', bookingIds: ['b-1'], status: 'CANCELLED' }])
    mockGetPayoutEligibleBookings.mockResolvedValue([eligibleBooking('b-1')])

    const { POST } = await import('@/app/api/admin/payouts/route')
    const res = await POST(requestWith({ vendorId: 'vendor-1', bookingIds: ['b-1'], note: 'batch' }))
    expect(res.status).toBe(200)
  })

  it('200 when conflicting payout is FAILED (failed payouts do not lock bookings)', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([{ id: 'payout-1', bookingIds: ['b-1'], status: 'FAILED' }])
    mockGetPayoutEligibleBookings.mockResolvedValue([eligibleBooking('b-1')])

    const { POST } = await import('@/app/api/admin/payouts/route')
    const res = await POST(requestWith({ vendorId: 'vendor-1', bookingIds: ['b-1'], note: 'batch' }))
    expect(res.status).toBe(200)
  })

  it('409 when a booking is not payout-eligible', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([])
    mockGetPayoutEligibleBookings.mockResolvedValue([]) // b-1 not eligible

    const { POST } = await import('@/app/api/admin/payouts/route')
    const res = await POST(requestWith({ vendorId: 'vendor-1', bookingIds: ['b-1'], note: 'batch' }))
    expect(res.status).toBe(409)
  })

  it('201 creates a payout batch from eligible bookings, sums amounts, writes audit log', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([])
    mockGetPayoutEligibleBookings.mockResolvedValue([
      eligibleBooking('b-1', { payoutPesewas: 990000 }),
      eligibleBooking('b-2', { payoutPesewas: 500000, storeId: 'store-1' }),
    ])

    const { POST } = await import('@/app/api/admin/payouts/route')
    const res = await POST(requestWith({ vendorId: 'vendor-1', bookingIds: ['b-1', 'b-2'], note: 'weekly payout' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.payout.status).toBe('PENDING')
    expect(body.payout.bookingIds).toEqual(['b-1', 'b-2'])
    expect(body.payout.amount).toBe(14900) // (990000 + 500000) / 100
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin-1', action: 'PAYOUT_CREATED' }),
    )
  })
})

describe('GET /api/admin/payouts (per vendor)', () => {
  it('200 lists payouts filtered by vendor and status', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([
      { id: 'payout-1', vendorId: 'vendor-1', status: 'PENDING' },
      { id: 'payout-2', vendorId: 'vendor-2', status: 'PAID' },
    ])

    const { GET } = await import('@/app/api/admin/payouts/route')
    const res = await GET(requestWith({} as unknown as never))
    // build a URL with search params
    const url = new URL('http://localhost/api/admin/payouts')
    url.searchParams.set('vendorId', 'vendor-1')
    url.searchParams.set('status', 'PENDING')
    const request = { url: url.toString() } as any
    const res2 = await GET(request)
    expect(res2.status).toBe(200)
    const body = await res2.json()
    expect(body.payouts).toHaveLength(1)
    expect(body.payouts[0].vendorId).toBe('vendor-1')
  })

  it('kind=booking returns only payouts with non-empty bookingIds', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([
      { id: 'payout-order-empty', bookingIds: [], status: 'PENDING' },
      { id: 'payout-order-null', bookingIds: null, status: 'PENDING' },
      { id: 'payout-booking-1', bookingIds: ['b-1'], status: 'PENDING' },
    ])

    const { GET } = await import('@/app/api/admin/payouts/route')
    const url = new URL('http://localhost/api/admin/payouts')
    url.searchParams.set('kind', 'booking')
    const request = { url: url.toString() } as any
    const res = await GET(request)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.payouts).toHaveLength(1)
    expect(body.payouts[0].id).toBe('payout-booking-1')
    expect(body.pagination.total).toBe(1)
  })

  it('403 when not an admin (list blocked)', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const { GET } = await import('@/app/api/admin/payouts/route')
    const url = new URL('http://localhost/api/admin/payouts')
    const request = { url: url.toString() } as any
    const res = await GET(request)
    expect(res.status).toBe(403)
  })

  it('kind=order returns payouts with NULL or empty bookingIds and excludes booking payouts', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([
      { id: 'payout-order-empty', bookingIds: [], status: 'PENDING' },
      { id: 'payout-order-null', bookingIds: null, status: 'PENDING' },
      { id: 'payout-booking-1', bookingIds: ['b-1'], status: 'PENDING' },
    ])

    const { GET } = await import('@/app/api/admin/payouts/route')
    const url = new URL('http://localhost/api/admin/payouts')
    url.searchParams.set('kind', 'order')
    const request = { url: url.toString() } as any
    const res = await GET(request)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.payouts).toHaveLength(2)
    expect(body.payouts.map((p) => p.id).sort()).toEqual(['payout-order-empty', 'payout-order-null'])
    expect(body.pagination.total).toBe(2)
  })

  it('no kind returns all payouts (current behaviour)', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([
      { id: 'payout-order-empty', bookingIds: [], status: 'PENDING' },
      { id: 'payout-booking-1', bookingIds: ['b-1'], status: 'PENDING' },
    ])

    const { GET } = await import('@/app/api/admin/payouts/route')
    const url = new URL('http://localhost/api/admin/payouts')
    const request = { url: url.toString() } as any
    const res = await GET(request)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.payouts).toHaveLength(2)
    expect(body.pagination.total).toBe(2)
  })
})
