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

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { createAuditLog } from '@/lib/audit-log'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockCreateAuditLog = vi.mocked(createAuditLog)

const now = new Date('2026-12-21T12:00:00Z')

function buildDispute(overrides: Record<string, unknown> = {}) {
  return {
    id: 'dispute-1',
    status: 'OPEN',
    reason: 'POOR_QUALITY',
    createdAt: new Date(now.getTime() - 10 * 60 * 60 * 1000), // 10h ago
    updatedAt: now,
    resolvedAt: null,
    evidence: [],
    booking: {
      id: 'booking-1',
      status: 'DISPUTED',
      totalAmount: 100,
      currency: 'GHS',
      source: 'ONLINE',
      completedAt: new Date(now.getTime() - 24 * 60 * 60 * 1000),
      noShowAt: null,
      disputedAt: now,
      customer: { id: 'customer-1', email: 'c@test.com', profile: { firstName: 'C', lastName: 'One' } },
      vendor: { id: 'vendor-1', email: 'v@test.com', profile: { firstName: 'V', lastName: 'One' } },
      store: { id: 'store-1', name: 'Store 1', isVerified: false },
      payments: [],
    },
    ...overrides,
  } as any
}

function requestWith(searchParams: Record<string, string> = {}) {
  const qs = new URLSearchParams(searchParams).toString()
  return {
    url: `http://localhost/api/admin/disputes${qs ? '?' + qs : ''}`,
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
  vi.useFakeTimers().setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

function prismaWith(disputes: any[], count: number) {
  mockGetPrisma.mockReturnValue({
    bookingDispute: {
      findMany: vi.fn(async ({ where, skip, take }: any) => {
        let filtered = disputes
        if (where.status) filtered = filtered.filter((d) => d.status === where.status)
        return filtered.slice(skip, skip + take)
      }),
      count: vi.fn(async ({ where }: any) => {
        if (where.status) return disputes.filter((d) => d.status === where.status).length
        return count
      }),
    },
  } as any)
}

describe('GET /api/admin/disputes', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const { GET } = await import('@/app/api/admin/disputes/route')
    const res = await GET(requestWith())
    expect(res.status).toBe(401)
  })

  it('403 when not admin', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const { GET } = await import('@/app/api/admin/disputes/route')
    const res = await GET(requestWith())
    expect(res.status).toBe(403)
  })

  it('200 lists disputes with pagination, SLA hours and overdue flag', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const open = buildDispute({ status: 'OPEN', createdAt: new Date(now.getTime() - 100 * 60 * 60 * 1000) }) // 100h ago -> overdue at 72h SLA
    const resolved = buildDispute({ id: 'dispute-2', status: 'RESOLVED_CUSTOMER' })
    prismaWith([open, resolved], 2)

    const { GET } = await import('@/app/api/admin/disputes/route')
    const res = await GET(requestWith())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.disputes).toHaveLength(2)
    expect(body.slaHours).toBe(72)
    const overdue = body.disputes.find((d: any) => d.id === 'dispute-1')
    expect(overdue.overdue).toBe(true)
    const notOverdue = body.disputes.find((d: any) => d.id === 'dispute-2')
    expect(notOverdue.overdue).toBe(false)
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin-1', action: 'SUPPORT_TICKET_UPDATED' }),
    )
  })

  it('filters by status', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([buildDispute({ status: 'OPEN' }), buildDispute({ status: 'UNDER_REVIEW' })], 2)

    const { GET } = await import('@/app/api/admin/disputes/route')
    const res = await GET(requestWith({ status: 'OPEN' }))
    const body = await res.json()
    expect(body.disputes).toHaveLength(1)
    expect(body.disputes[0].status).toBe('OPEN')
  })

  it('ignores invalid status filter', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith([buildDispute()], 1)

    const { GET } = await import('@/app/api/admin/disputes/route')
    const res = await GET(requestWith({ status: 'NOT_A_STATUS' }))
    const body = await res.json()
    expect(body.disputes).toHaveLength(1)
  })
})
