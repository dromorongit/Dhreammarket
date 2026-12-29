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
import { POST } from '@/app/api/admin/payouts/[id]/pay/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockCreateAuditLog = vi.mocked(createAuditLog)

const now = new Date('2026-12-21T12:00:00Z')

function requestWith(body: unknown) {
  return {
    url: 'http://localhost/api/admin/payouts/payout-1/pay',
    json: async () => body,
  } as any
}

const routeParams = { params: { id: 'payout-1' } }

const post = (body: unknown) => POST(requestWith(body), routeParams)

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
  vi.useFakeTimers().setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

function prismaWith(payout: any) {
  const vendorPayoutMocks = {
    findUnique: vi.fn(async () => payout),
    update: vi.fn(async ({ where, data }: any) => ({ id: where.id, ...payout, ...data })),
  }
  mockGetPrisma.mockReturnValue({
    vendorPayout: vendorPayoutMocks,
    $transaction: vi.fn(async (fn: any) => fn({ vendorPayout: vendorPayoutMocks })),
  } as any)
}

describe('POST /api/admin/payouts/[id]/pay (mark as paid)', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const res = await post({ reference: 'ref-1' })
    expect(res.status).toBe(401)
  })

  it('403 when not an admin (pay blocked, no write)', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const res = await post({ reference: 'ref-1' })
    expect(res.status).toBe(403)
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
  })

  it('400 when reference missing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    expect((await post({})).status).toBe(400)
  })

  it('404 when payout not found', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetPrisma.mockReturnValue({ vendorPayout: { findUnique: vi.fn(async () => null) } } as any)
    const res = await post({ reference: 'ref-1' })
    expect(res.status).toBe(404)
  })

  it('400 when payout is an order payout (no bookingIds)', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({ id: 'payout-1', status: 'PENDING' }) // no bookingIds => order payout
    const res = await post({ reference: 'ref-1' })
    expect(res.status).toBe(400)
  })

  it('409 when already paid', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({ id: 'payout-1', status: 'PAID', bookingIds: ['booking_1'] })
    const res = await post({ reference: 'ref-1' })
    expect(res.status).toBe(409)
  })

  it('409 when cancelled', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({ id: 'payout-1', status: 'CANCELLED', bookingIds: ['booking_1'] })
    const res = await post({ reference: 'ref-1' })
    expect(res.status).toBe(409)
  })

  it('409 when failed', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({ id: 'payout-1', status: 'FAILED', bookingIds: ['booking_1'] })
    const res = await post({ reference: 'ref-1' })
    expect(res.status).toBe(409)
  })

  it('200 marks paid with reference, note, paidBy and paidAt, writes audit log', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({ id: 'payout-1', status: 'PENDING', bookingIds: ['booking_1'], paidBy: null, paidAt: null })

    const res = await post({ reference: 'MM-REF-123', note: 'manual mobile money transfer' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.payout.status).toBe('PAID')
    expect(body.payout.reference).toBe('MM-REF-123')
    expect(body.payout.note).toBe('manual mobile money transfer')
    expect(body.payout.paidBy).toBe('admin-1')
    expect(body.payout.paidAt).toBeDefined()
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin-1', action: 'PAYOUT_STATUS_UPDATED' }),
    )
  })
})
