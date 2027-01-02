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

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
}))

vi.mock('@/lib/booking/refund-guard', () => ({
  getRefundClaim: vi.fn(async () => null),
}))

import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { createAuditLog } from '@/lib/audit-log'
import { createNotification } from '@/lib/notifications'
import { getRefundClaim } from '@/lib/booking/refund-guard'
import { POST } from '@/app/api/admin/bookings/[id]/refund/mark/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockCreateAuditLog = vi.mocked(createAuditLog)
const mockCreateNotification = vi.mocked(createNotification)
const mockGetRefundClaim = vi.mocked(getRefundClaim)

function requestWith(body: unknown) {
  return {
    url: 'http://localhost/api/admin/bookings/booking-1/refund/mark',
    json: async () => body,
  } as any
}

const routeParams = { params: { id: 'booking-1' } }
const post = (body: unknown) => POST(requestWith(body), routeParams)

function prismaWith(booking: any) {
  mockGetPrisma.mockReturnValue({
    booking: {
      findUnique: vi.fn(async () => booking),
    },
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
  mockGetRefundClaim.mockResolvedValue(null)
})

describe('POST /api/admin/bookings/[id]/refund/mark (mark refunded)', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const res = await post({ amount: 100, paystackReference: 'ref-1', confirm: true, note: 'x' })
    expect(res.status).toBe(401)
  })

  it('403 when not an admin (mark blocked, no write)', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const res = await post({ amount: 100, paystackReference: 'ref-1', confirm: true, note: 'x' })
    expect(res.status).toBe(403)
    expect(mockGetRefundClaim).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('400 when body missing required fields', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({ id: 'booking-1', customerId: 'customer-1', vendorId: 'vendor-1', payments: [], refundClaims: [] })
    expect((await post({})).status).toBe(400)
  })

  it('409 when no refund claim found', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({ id: 'booking-1', customerId: 'customer-1', vendorId: 'vendor-1', payments: [], refundClaims: [] })
    mockGetRefundClaim.mockResolvedValue(null)
    const res = await post({ amount: 100, paystackReference: 'ref-1', confirm: true, note: 'x' })
    expect(res.status).toBe(409)
  })
})
