import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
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

import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { GET } from '@/app/api/admin/disputes/[id]/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)

function requestWith() {
  return { url: 'http://localhost/api/admin/disputes/dispute-1' } as any
}

const routeParams = { params: { id: 'dispute-1' } }

const now = new Date('2026-12-21T12:00:00Z')

function buildDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: 'dispute-1',
    status: 'OPEN',
    reason: 'POOR_QUALITY',
    description: 'Item not as described',
    customerClaim: 'It broke after one use.',
    vendorResponse: 'It was fine when shipped.',
    adminNotes: null,
    resolution: null,
    resolvedAt: null,
    createdAt: now,
    updatedAt: now,
    booking: {
      id: 'booking-1',
      status: 'DISPUTED',
      totalAmount: 100,
      currency: 'GHS',
      source: 'ONLINE',
      completedAt: null,
      noShowAt: null,
      disputedAt: now,
      customer: { id: 'customer-1', email: 'c@test.com', profile: { id: 'p1', firstName: 'C', lastName: 'One', email: 'c@test.com' } },
      vendor: { id: 'vendor-1', email: 'v@test.com', profile: { id: 'p2', firstName: 'V', lastName: 'One', email: 'v@test.com' } },
      store: { id: 'store-1', name: 'Store 1', isVerified: false },
      payments: [
        { id: 'payment-1', type: 'ONLINE', status: 'PAID', amount: 100, currency: 'GHS', reference: 'ref-1', paystackRef: 'ps_ref', refundedAmount: 0, paidAt: now },
      ],
      statusHistory: [
        { id: 'h1', status: 'DISPUTED', changedBy: 'customer-1', actorType: 'CUSTOMER', notes: 'Opened dispute', createdAt: now },
      ],
    },
    evidence: [
      { id: 'ev-1', url: 'https://example.com/ev.jpg', fileName: 'evidence.jpg', mimeType: 'image/jpeg', sizeBytes: 1024, createdAt: now },
    ],
    ...overrides,
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers().setSystemTime(now)
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
})

afterEach(() => {
  vi.useRealTimers()
})

function prismaWith(detail: any) {
  mockGetPrisma.mockReturnValue({
    bookingDispute: { findUnique: vi.fn(async () => detail) },
  } as any)
}

describe('GET /api/admin/disputes/[id]', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const res = await GET(requestWith(), routeParams)
    expect(res.status).toBe(401)
  })

  it('403 when not admin', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const res = await GET(requestWith(), routeParams)
    expect(res.status).toBe(403)
  })

  it('404 when dispute not found', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetPrisma.mockReturnValue({ bookingDispute: { findUnique: vi.fn(async () => null) } } as any)
    const res = await GET(requestWith(), routeParams)
    expect(res.status).toBe(404)
  })

  it('200 returns dispute, booking with customer/vendor/payments and evidence', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith(buildDetail())

    const res = await GET(requestWith(), routeParams)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.dispute.id).toBe('dispute-1')
    expect(body.dispute.status).toBe('OPEN')
    expect(body.dispute.customerClaim).toBe('It broke after one use.')
    expect(body.dispute.vendorResponse).toBe('It was fine when shipped.')

    expect(body.booking.id).toBe('booking-1')
    expect(body.booking.customer.email).toBe('c@test.com')
    expect(body.booking.vendor.email).toBe('v@test.com')
    expect(body.booking.store.name).toBe('Store 1')
    expect(body.booking.payments).toHaveLength(1)
    expect(body.booking.payments[0].paystackRef).toBe('ps_ref')
    expect(body.booking.statusHistory).toHaveLength(1)

    expect(body.evidence).toHaveLength(1)
    expect(body.evidence[0].fileName).toBe('evidence.jpg')
  })
})
