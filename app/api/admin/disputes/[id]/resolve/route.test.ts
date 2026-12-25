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

function storedIntent(overrides: Record<string, unknown> = {}) {
  return {
    outcome: 'CUSTOMER',
    amount: undefined,
    percent: undefined,
    targetRefundPesewas: 1000000,
    notes: 'intent notes',
    claimedAt: new Date(now.getTime() - 5 * 60 * 1000).toISOString(),
    claimToken: 'token-1',
    ...overrides,
  } as any
}

function buildDispute(overrides: Record<string, unknown> = {}) {
  const { booking: bookingOverrides, ...rest } = overrides
  return {
    id: 'dispute-1',
    status: 'OPEN',
    reason: 'POOR_QUALITY',
    adminNotes: null,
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

function prismaWith(dispute: any, secondFindResult?: any) {
  const claimed = {
    ...dispute,
    status: 'UNDER_REVIEW',
    adminNotes: dispute.adminNotes ?? null,
  } as any
  mockGetPrisma.mockReturnValue({
    bookingDispute: {
      findUnique: vi.fn()
        .mockResolvedValueOnce(dispute)
        .mockResolvedValueOnce(secondFindResult ?? claimed),
      updateMany: vi.fn(async () => ({ count: 1 })),
      update: vi.fn(async () => ({ id: dispute.id, ...dispute })),
    },
    booking: {
      update: vi.fn(async () => dispute.booking),
    },
    bookingStatusHistory: {
      create: vi.fn(async () => ({})),
    },
  } as any)
}

function updateManyFailsSecond() {
  const updateMany = vi.fn()
    .mockResolvedValueOnce({ count: 1 })
    .mockResolvedValueOnce({ count: 0 })
  mockGetPrisma.mockReturnValue({
    bookingDispute: {
      findUnique: vi.fn(async () => buildDispute()),
      updateMany,
      update: vi.fn(async () => ({ id: 'dispute-1' })),
    },
    booking: {
      update: vi.fn(async () => buildDispute().booking),
    },
    bookingStatusHistory: {
      create: vi.fn(async () => ({})),
    },
  } as any)
  return updateMany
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

  it('409 when dispute already resolved', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith(buildDispute({ status: 'RESOLVED_CUSTOMER' }))
    const res = await post({ outcome: 'CUSTOMER', notes: 'n' })
    expect(res.status).toBe(409)
  })

  it('400 SPLIT amount <= 0', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    expect((await post({ outcome: 'SPLIT', notes: 'n', amount: 0 })).status).toBe(400)
    expect((await post({ outcome: 'SPLIT', notes: 'n', amount: -50 })).status).toBe(400)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('400 SPLIT amount exceeds refundable', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ booking: { payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'SPLIT', notes: 'n', amount: 20000 })
    expect(res.status).toBe(400)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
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
    expect(body.target).toBe(1000000)
    expect(body.refunded).toBe(1000000)
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 1000000, expect.any(String), undefined, false)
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
    expect(body.target).toBe(0)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('SPLIT outcome with percent: refunds that percent of remaining', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ booking: { payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'SPLIT', notes: 'shared fault', percent: 50 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.outcome).toBe('SPLIT')
    expect(body.target).toBe(500000)
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 500000, expect.any(String), undefined, false)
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
    expect(body.target).toBe(0)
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

  // ---- New claim behavior ----

  it('concurrent resolve: exactly one claims and calls Paystack; second gets 409', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const updateMany = updateManyFailsSecond()

    const first = await post({ outcome: 'CUSTOMER', notes: 'first attempt' })
    expect(first.status).toBe(200)

    const second = await post({ outcome: 'CUSTOMER', notes: 'second attempt' })
    expect(second.status).toBe(409)
    expect(updateMany).toHaveBeenCalledTimes(2)
    // Exactly one request reached Paystack.
    expect(mockRefundBookingPayment).toHaveBeenCalledTimes(1)
  })

  it('mismatched outcome returns 400 and changes nothing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const itent = storedIntent()
    const dispute = buildDispute({
      status: 'UNDER_REVIEW',
      adminNotes: JSON.stringify({ notes: 'pre-existing admin note', intent: itent }),
      booking: { payments: [paidPayment()] },
    })
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const update = vi.fn(async () => ({ id: 'dispute-1' }))
    mockGetPrisma.mockReturnValue({
      bookingDispute: {
        findUnique: vi.fn(async () => dispute),
        updateMany,
        update,
      },
      booking: { update: vi.fn(async () => ({})) },
      bookingStatusHistory: { create: vi.fn(async () => ({})) },
    } as any)

    const res = await post({ outcome: 'VENDOR', notes: 'second attempt' })
    expect(res.status).toBe(400)
    // Changes nothing: no claim write, no release, no Paystack call.
    expect(updateMany).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'OPEN' } }))
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('mismatched amount returns 400 and changes nothing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const itent = storedIntent({ percent: 50 })
    const dispute = buildDispute({
      status: 'UNDER_REVIEW',
      adminNotes: JSON.stringify({ notes: 'pre-existing admin note', intent: itent }),
      booking: { payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] },
    })
    const updateMany = vi.fn(async () => ({ count: 1 }))
    mockGetPrisma.mockReturnValue({
      bookingDispute: {
        findUnique: vi.fn(async () => dispute),
        updateMany,
        update: vi.fn(async () => ({ id: 'dispute-1' })),
      },
      booking: { update: vi.fn(async () => ({})) },
      bookingStatusHistory: { create: vi.fn(async () => ({})) },
    } as any)

    const res = await post({ outcome: 'CUSTOMER', notes: 'item not delivered', percent: 30 })
    expect(res.status).toBe(400)
    expect(updateMany).not.toHaveBeenCalled()
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('keeps existing admin notes alongside the stored intent', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ adminNotes: 'pre-existing admin note' })
    prismaWith(dispute)

    await post({ outcome: 'CUSTOMER', notes: 'item not delivered' })

    const updateManyCall = mockGetPrisma().bookingDispute.updateMany.mock.calls[0]
    const stored = JSON.parse(updateManyCall[0].data.adminNotes)
    expect(stored.notes).toBe('pre-existing admin note')
    expect(stored.intent.notes).toBe('item not delivered')
    expect(typeof stored.intent.claimToken).toBe('string')
    expect(typeof stored.intent.claimedAt).toBe('string')
    expect(mockRefundBookingPayment).toHaveBeenCalledTimes(1)
  })

  it('second request on a fresh claim gets 409 and does not call Paystack', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const claimed = {
      ...buildDispute(),
      status: 'UNDER_REVIEW',
      adminNotes: JSON.stringify({ notes: '', intent: storedIntent() }),
    } as any
    mockGetPrisma.mockReturnValue({
      bookingDispute: {
        findUnique: vi.fn(async () => claimed),
        updateMany: vi.fn(async () => ({ count: 0 })),
        update: vi.fn(async () => ({})),
      },
      booking: { update: vi.fn(async () => ({})) },
      bookingStatusHistory: { create: vi.fn(async () => ({})) },
    } as any)

    const res = await post({ outcome: 'CUSTOMER', notes: 'second attempt' })
    expect(res.status).toBe(409)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('expired claim is taken over with an atomic compare on the previous value', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const itent = storedIntent({ claimedAt: new Date(now.getTime() - 11 * 60 * 1000).toISOString() }) // expired
    const previous = JSON.stringify({ notes: 'pre-existing admin note', intent: itent })
    const updateMany = vi.fn(async () => ({ count: 1 }))
    const dispute = buildDispute({
      status: 'UNDER_REVIEW',
      adminNotes: previous,
      booking: { payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] },
    })
    mockGetPrisma.mockReturnValue({
      bookingDispute: {
        findUnique: vi.fn(async () => dispute),
        updateMany,
        update: vi.fn(async () => ({ id: 'dispute-1' })),
      },
      booking: { update: vi.fn(async () => ({})) },
      bookingStatusHistory: { create: vi.fn(async () => ({})) },
    } as any)

    const res = await post({ outcome: 'CUSTOMER', notes: 'take over' })
    expect(res.status).toBe(200)
    // Atomic compare on the previous adminNotes value.
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'dispute-1', status: 'UNDER_REVIEW', adminNotes: previous } })
    )
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 1000000, expect.any(String), undefined, false)
  })

  it('unexpired claim held by another token is rejected with 409', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const itent = storedIntent() // unexpired, claimToken 'token-1'
    const dispute = buildDispute({
      status: 'UNDER_REVIEW',
      adminNotes: JSON.stringify({ notes: '', intent: itent }),
      booking: { payments: [paidPayment()] },
    })
    mockGetPrisma.mockReturnValue({
      bookingDispute: {
        findUnique: vi.fn(async () => dispute),
        updateMany: vi.fn(async () => ({ count: 1 })),
        update: vi.fn(async () => ({ id: 'dispute-1' })),
      },
      booking: { update: vi.fn(async () => ({})) },
      bookingStatusHistory: { create: vi.fn(async () => ({})) },
    } as any)

    const res = await post({ outcome: 'CUSTOMER', notes: 'someone else', claimToken: 'other-token' })
    expect(res.status).toBe(409)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('resume: token owner continues an unexpired claim using the stored target', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const itent = storedIntent()
    const dispute = buildDispute({
      status: 'UNDER_REVIEW',
      adminNotes: JSON.stringify({ notes: '', intent: itent }),
      booking: { payments: [paidPayment({ amount: 10000, refundedAmount: 2500 })] },
    })
    prismaWith(dispute)

    const res = await post({ outcome: 'CUSTOMER', notes: 'intent notes', claimToken: 'token-1' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.target).toBe(1000000)
    // Already refunded 250000 -> refund remaining 750000 using the stored target.
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 750000, expect.any(String), undefined, false)
  })
})
