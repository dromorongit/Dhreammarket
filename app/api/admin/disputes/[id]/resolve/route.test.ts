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

vi.mock('@/lib/booking/refund-guard', () => ({
  claimRefundBooking: vi.fn(async () => ({ claimed: true, claimToken: 'token-new', existingProgress: null })),
  releaseRefundClaim: vi.fn(async () => {}),
  clearRefundClaim: vi.fn(async () => {}),
  updateRefundClaimProgress: vi.fn(async () => {}),
  emptyProgress: vi.fn(() => ({ refunds: [], refundLeft: 0, complete: false })),
  getRefundClaim: vi.fn(async () => null),
  refundMoneySent: vi.fn(() => false),
  refundIntentChanged: vi.fn(() => false),
}))

import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { findTransitionRule } from '@/lib/booking/state-machine'
import { refundBookingPayment } from '@/lib/booking/payments'
import { createNotification } from '@/lib/notifications'
import { createAuditLog } from '@/lib/audit-log'
import {
  claimRefundBooking,
  releaseRefundClaim,
  clearRefundClaim,
  updateRefundClaimProgress,
  emptyProgress,
  getRefundClaim,
  refundMoneySent,
  refundIntentChanged,
} from '@/lib/booking/refund-guard'
import { POST } from '@/app/api/admin/disputes/[id]/resolve/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockFindTransitionRule = vi.mocked(findTransitionRule)
const mockRefundBookingPayment = vi.mocked(refundBookingPayment)
const mockCreateNotification = vi.mocked(createNotification)
const mockCreateAuditLog = vi.mocked(createAuditLog)
const mockClaimRefundBooking = vi.mocked(claimRefundBooking)
const mockReleaseRefundClaim = vi.mocked(releaseRefundClaim)
const mockClearRefundClaim = vi.mocked(clearRefundClaim)
const mockUpdateRefundClaimProgress = vi.mocked(updateRefundClaimProgress)
const mockEmptyProgress = vi.mocked(emptyProgress)
const mockGetRefundClaim = vi.mocked(getRefundClaim)
const mockRefundMoneySent = vi.mocked(refundMoneySent)
const mockRefundIntentChanged = vi.mocked(refundIntentChanged)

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

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
  mockRefundBookingPayment.mockResolvedValue({ success: true })
  mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
  mockReleaseRefundClaim.mockResolvedValue(undefined)
  mockClearRefundClaim.mockResolvedValue(undefined)
  mockUpdateRefundClaimProgress.mockResolvedValue(undefined)
  mockEmptyProgress.mockImplementation((target: number) => ({ refunds: [], refundLeft: target, complete: false }))
  mockGetRefundClaim.mockResolvedValue(null)
  mockFindTransitionRule.mockReturnValue({ from: 'DISPUTED', to: 'REFUNDED', actors: ['ADMIN'] })
  vi.useFakeTimers().setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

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

  // ---- New claim behavior via booking_refund_claims ----

  it('concurrent resolve: exactly one claims and calls Paystack; second gets 409', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking
      .mockResolvedValueOnce({ claimed: true, claimToken: 'token-1', existingProgress: null })
      .mockResolvedValueOnce({ claimed: false, claimToken: 'token-1', existingProgress: null })

    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    const first = await post({ outcome: 'CUSTOMER', notes: 'first attempt' })
    expect(first.status).toBe(200)

    // Re-setup Prisma mock for the second request (findUnique was consumed twice)
    const claimed2 = { ...dispute, status: 'UNDER_REVIEW', adminNotes: null }
    mockGetPrisma.mockReturnValue({
      bookingDispute: {
        findUnique: vi.fn(async () => claimed2),
        update: vi.fn(async () => ({ id: dispute.id, ...dispute })),
      },
      booking: {
        update: vi.fn(async () => dispute.booking),
      },
      bookingStatusHistory: {
        create: vi.fn(async () => ({})),
      },
    } as any)

    const second = await post({ outcome: 'CUSTOMER', notes: 'second attempt' })
    expect(second.status).toBe(409)
    expect(mockRefundBookingPayment).toHaveBeenCalledTimes(1)
  })

  it('claim not granted returns 409 and changes nothing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: false, claimToken: 'other-token', existingProgress: null })
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'CUSTOMER', notes: 'second attempt' })
    expect(res.status).toBe(409)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('partial failure releases claim and returns 409 without transitioning', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockRefundBookingPayment.mockResolvedValueOnce({ success: false, error: 'Paystack failed' })
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'CUSTOMER', notes: 'item not delivered' })
    expect(res.status).toBe(409)
    expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
  })

  it('resume: existing progress is preserved and remaining amount refunded', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({
      claimed: true,
      claimToken: 'token-1',
      existingProgress: {
        refunds: [{ paymentId: 'payment-1', amountPesewas: 250000, online: true, success: true }],
        refundLeft: 750000,
        complete: false,
      },
    })
    const dispute = buildDispute({
      booking: { payments: [paidPayment({ amount: 10000, refundedAmount: 2500 })] },
    })
    prismaWith(dispute)

    const res = await post({ outcome: 'CUSTOMER', notes: 'intent notes', claimToken: 'token-1' })
    expect(res.status).toBe(200)
    // Already refunded 250000 -> refund remaining 750000 using the stored target.
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 750000, expect.any(String), undefined, false)
  })

  it('writes audit log after successful resolution', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    await post({ outcome: 'CUSTOMER', notes: 'test' })
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DISPUTE_RESOLVED', entityId: 'booking-1' })
    )
  })

  function storedClaimWithMoney(intent: unknown, progress: unknown) {
    return {
      id: 'claim-1',
      bookingId: 'booking-1',
      claimToken: null,
      claimedAt: null,
      intent,
      progress,
    }
  }

  it('400 when stored intent outcome differs after money was sent', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetRefundClaim.mockResolvedValue(
      storedClaimWithMoney(
        { outcome: 'CUSTOMER', amount: 1000000, percent: undefined, targetRefundPesewas: 1000000, notes: 'first', claimToken: 'token-old', claimedAt: now.toISOString() },
        { refunds: [{ paymentId: 'payment-1', amountPesewas: 1000000, online: true, success: true }], refundLeft: 0, complete: true },
      ),
    )
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(true)
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'VENDOR', notes: 'changed mind' })
    expect(res.status).toBe(400)
    expect(mockClaimRefundBooking).not.toHaveBeenCalled()
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    expect(mockReleaseRefundClaim).not.toHaveBeenCalled()
    expect(mockUpdateRefundClaimProgress).not.toHaveBeenCalled()
  })

  it('400 when stored intent amount differs after money was sent', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetRefundClaim.mockResolvedValue(
      storedClaimWithMoney(
        { outcome: 'SPLIT', amount: 500000, percent: 50, targetRefundPesewas: 500000, notes: 'first', claimToken: 'token-old', claimedAt: now.toISOString() },
        { refunds: [{ paymentId: 'payment-1', amountPesewas: 500000, online: true, success: true }], refundLeft: 0, complete: true },
      ),
    )
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(true)
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'SPLIT', notes: 'changed mind', percent: 80 })
    expect(res.status).toBe(400)
    expect(mockClaimRefundBooking).not.toHaveBeenCalled()
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    expect(mockReleaseRefundClaim).not.toHaveBeenCalled()
    expect(mockUpdateRefundClaimProgress).not.toHaveBeenCalled()
  })

  it('400 when stored intent percent differs after money was sent', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetRefundClaim.mockResolvedValue(
      storedClaimWithMoney(
        { outcome: 'SPLIT', amount: undefined, percent: 50, targetRefundPesewas: 500000, notes: 'first', claimToken: 'token-old', claimedAt: now.toISOString() },
        { refunds: [{ paymentId: 'payment-1', amountPesewas: 500000, online: true, success: true }], refundLeft: 0, complete: true },
      ),
    )
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(true)
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'SPLIT', notes: 'changed mind', percent: 25 })
    expect(res.status).toBe(400)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('200 when stored intent matches after money was sent and resumes the remainder', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetRefundClaim.mockResolvedValue(
      storedClaimWithMoney(
        { outcome: 'CUSTOMER', amount: 1000000, percent: undefined, targetRefundPesewas: 1000000, notes: 'first', claimToken: 'token-old', claimedAt: now.toISOString() },
        { refunds: [{ paymentId: 'payment-1', amountPesewas: 500000, online: true, success: true }], refundLeft: 500000, complete: false },
      ),
    )
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(false)
    const dispute = buildDispute({ booking: { payments: [paidPayment({ refundedAmount: 5000 })] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'CUSTOMER', notes: 'resume', claimToken: 'token-old' })
    expect(res.status).toBe(200)
    // Money was already sent; only the remaining 500000 is (re)refunded.
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 500000, expect.any(String), undefined, false)
  })

  it('400 on changed retry after partial failure released the claim, and changes nothing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    // Partial failure path released the claim (token cleared) but kept the
    // intent and progress showing money was sent.
    mockGetRefundClaim.mockResolvedValue(
      storedClaimWithMoney(
        { outcome: 'CUSTOMER', amount: 1000000, percent: undefined, targetRefundPesewas: 1000000, notes: 'first', claimToken: null, claimedAt: null },
        { refunds: [{ paymentId: 'payment-1', amountPesewas: 400000, online: true, success: true }], refundLeft: 600000, complete: false },
      ),
    )
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(true)
    const dispute = buildDispute({ booking: { payments: [paidPayment()] } })
    prismaWith(dispute)

    const res = await post({ outcome: 'VENDOR', notes: 'changed retry' })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('different')
    expect(mockClaimRefundBooking).not.toHaveBeenCalled()
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    expect(mockReleaseRefundClaim).not.toHaveBeenCalled()
    expect(mockUpdateRefundClaimProgress).not.toHaveBeenCalled()
  })
})
