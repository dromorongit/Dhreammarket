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

vi.mock('@/lib/booking/state-machine', () => ({
  findTransitionRule: vi.fn(() => ({ from: 'DISPUTED', to: 'REFUNDED', actors: ['ADMIN'] })),
  getActorFromRole: vi.fn(() => 'ADMIN'),
}))

vi.mock('@/lib/booking/payments', () => ({
  refundBookingPayment: vi.fn(async () => ({ success: true })),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
}))

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { findTransitionRule } from '@/lib/booking/state-machine'
import { refundBookingPayment } from '@/lib/booking/payments'
import { createNotification } from '@/lib/notifications'
import { createAuditLog } from '@/lib/audit-log'
import { POST } from '@/app/api/admin/disputes/[id]/resolve/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockFindTransitionRule = vi.mocked(findTransitionRule)
const mockRefundBookingPayment = vi.mocked(refundBookingPayment)
const mockCreateNotification = vi.mocked(createNotification)
const mockCreateAuditLog = vi.mocked(createAuditLog)

const now = new Date('2026-12-21T12:00:00Z')

function paidPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'payment-1',
    status: 'PAID',
    amount: 10000,
    currency: 'GHS',
    paystackRef: 'ps_ref_1',
    refundedAmount: 0,
    ...overrides,
  } as any
}

function offlinePayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'payment-offline',
    status: 'PAID',
    amount: 10000,
    currency: 'GHS',
    paystackRef: null,
    refundedAmount: 0,
    ...overrides,
  } as any
}

function buildDispute(overrides: Record<string, unknown> = {}) {
  const { booking: bookingOverrides, ...rest } = overrides
  return {
    id: 'dispute-1',
    status: 'OPEN',
    reason: 'POOR_QUALITY',
    booking: {
      id: 'booking-1',
      status: 'DISPUTED',
      customerId: 'customer-1',
      vendorId: 'vendor-1',
      completedAt: new Date(now.getTime() - 5 * 60 * 60 * 1000),
      payments: [paidPayment()],
      ...bookingOverrides,
    },
    ...rest,
  } as any
}

function requestWith(body: unknown) {
  return {
    url: 'http://localhost/api/admin/disputes/dispute-1/resolve',
    json: async () => body,
  } as any
}

const routeParams = { params: { id: 'dispute-1' } }

const post = (body: unknown) => POST(requestWith(body), routeParams)

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
  mockRefundBookingPayment.mockResolvedValue({ success: true })
  vi.useFakeTimers().setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

function prismaWith(dispute: any) {
  mockGetPrisma.mockReturnValue({
    bookingDispute: { findUnique: vi.fn(async () => dispute) },
    booking: { update: vi.fn(async () => dispute.booking) },
    bookingStatusHistory: { create: vi.fn(async () => ({})) },
    bookingDispute: {
      findUnique: vi.fn(async () => dispute),
      update: vi.fn(async () => ({ id: dispute.id, ...dispute })),
    },
  } as any)
}

describe('POST /api/admin/disputes/[id]/resolve', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const res = await post({ outcome: 'CUSTOMER', notes: 'n' })
    expect(res.status).toBe(401)
  })

  it('403 when not admin', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const res = await post({ outcome: 'CUSTOMER', notes: 'n' })
    expect(res.status).toBe(403)
  })

  it('400 when outcome missing or invalid', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    expect((await post({ notes: 'n' })).status).toBe(400)
    expect((await post({ outcome: 'MEDIA', notes: 'n' })).status).toBe(400)
  })

  it('400 when notes missing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    expect((await post({ outcome: 'CUSTOMER' })).status).toBe(400)
  })

  it('404 when dispute not found', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetPrisma.mockReturnValue({ bookingDispute: { findUnique: vi.fn(async () => null) } } as any)
    const res = await post({ outcome: 'CUSTOMER', notes: 'n' })
    expect(res.status).toBe(404)
  })

  it('409 when booking not in DISPUTED status', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith(buildDispute({ booking: { status: 'COMPLETED' } }))
    const res = await post({ outcome: 'CUSTOMER', notes: 'n' })
    expect(res.status).toBe(409)
  })

  it('CUSTOMER outcome with online payment: full refund via Paystack, booking REFUNDED', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'CUSTOMER', notes: 'item not delivered' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.outcome).toBe('CUSTOMER')
    expect(body.targetStatus).toBe('REFUNDED')
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 1000000, expect.any(String), undefined, false)
    expect(mockCreateNotification).toHaveBeenCalledWith('customer-1', expect.anything(), 'Dispute Resolved', expect.anything())
    expect(mockCreateNotification).toHaveBeenCalledWith('vendor-1', expect.anything(), 'Dispute Resolved', expect.anything())
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin-1', action: 'DISPUTE_RESOLVED' }),
    )
  })

  it('CUSTOMER outcome with offline payment: recorded without Paystack', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ booking: { payments: [offlinePayment()] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'CUSTOMER', notes: 'cash refund' })
    expect(res.status).toBe(200)
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-offline', 1000000, expect.any(String), undefined, true)
  })

  it('VENDOR outcome: no refund, booking COMPLETED', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'VENDOR', notes: 'service was delivered' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.outcome).toBe('VENDOR')
    expect(body.targetStatus).toBe('COMPLETED')
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ afterData: expect.objectContaining({ outcome: 'VENDOR', totalRefundPesewas: 0 }) }),
    )
  })

  it('SPLIT outcome with percent: refunds that percent of remaining', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ booking: { payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'SPLIT', notes: 'shared fault', percent: 50 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.outcome).toBe('SPLIT')
    expect(body.totalRefundPesewas).toBe(500000)
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 500000, expect.any(String), undefined, false)
  })

  it('SPLIT outcome with amount caps at remaining', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ booking: { payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'SPLIT', notes: 'partial', amount: 20000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.totalRefundPesewas).toBe(1000000)
  })

  it('no double-refund: skips payments with no remaining amount', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({
      booking: { payments: [paidPayment({ refundedAmount: 10000 })] },
    })
    prismaWith(dispute)

    const res = await post({ outcome: 'CUSTOMER', notes: 'again' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.totalRefundPesewas).toBe(0)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('distributes a partial refund across multiple payments until total is met', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({
      booking: {
        payments: [
          paidPayment({ id: 'payment-a', amount: 6000, refundedAmount: 0 }),
          paidPayment({ id: 'payment-b', amount: 4000, refundedAmount: 0 }),
        ],
      },
    })
    prismaWith(dispute)

    const res = await post({ outcome: 'CUSTOMER', notes: 'full' })
    expect(res.status).toBe(200)
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-a', 600000, expect.any(String), undefined, false)
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-b', 400000, expect.any(String), undefined, false)
  })
})
