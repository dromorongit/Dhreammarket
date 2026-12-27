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
  findTransitionRule: vi.fn(() => ({ from: 'COMPLETED', to: 'REFUNDED', actors: ['ADMIN'] })),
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
  claimRefundBooking: vi.fn(),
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
  getRefundClaim,
  refundMoneySent,
  refundIntentChanged,
} from '@/lib/booking/refund-guard'
import { POST } from '@/app/api/admin/bookings/[id]/refund/route'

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
const mockGetRefundClaim = vi.mocked(getRefundClaim)
const mockRefundMoneySent = vi.mocked(refundMoneySent)
const mockRefundIntentChanged = vi.mocked(refundIntentChanged)

const now = new Date('2026-12-25T10:00:00Z')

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

function buildBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    status: 'COMPLETED',
    customerId: 'customer-1',
    vendorId: 'vendor-1',
    payments: [paidPayment()],
    ...overrides,
  } as any
}

function requestWith(body: unknown) {
  return {
    url: 'http://localhost/api/admin/bookings/booking-1/refund',
    json: async () => body,
  } as any
}

const routeParams = { params: { id: 'booking-1' } }

const post = (body: unknown) => POST(requestWith(body), routeParams)

function prismaWith(booking: any, secondFindResult?: any) {
  mockGetPrisma.mockReturnValue({
    booking: {
      findUnique: vi.fn()
        .mockResolvedValueOnce(booking)
        .mockResolvedValueOnce(secondFindResult ?? booking),
      update: vi.fn(async () => ({ ...booking, status: 'REFUNDED', refundedAt: new Date() })),
    },
    $transaction: vi.fn(async (fn: any) => {
      const tx = {
        booking: { update: vi.fn(async () => ({ ...booking, status: 'REFUNDED', refundedAt: new Date() })) },
        bookingStatusHistory: { create: vi.fn(async () => ({})) },
      }
      return fn(tx)
    }),
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
  mockRefundBookingPayment.mockResolvedValue({ success: true })
  mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
  mockFindTransitionRule.mockReturnValue({ from: 'COMPLETED', to: 'REFUNDED', actors: ['ADMIN'] })
  mockGetRefundClaim.mockResolvedValue(null)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('POST /api/admin/bookings/[id]/refund', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const res = await post({ reason: 'test', amount: 100 })
    expect(res.status).toBe(401)
  })

  it('400 when reason missing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    expect((await post({ amount: 100 })).status).toBe(400)
  })

  it('400 when amount <= 0', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    expect((await post({ reason: 'test', amount: 0 })).status).toBe(400)
    expect((await post({ reason: 'test', amount: -50 })).status).toBe(400)
  })

  it('400 when amount exceeds refundable amount', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith(buildBooking({ payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] }))
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })

    const res = await post({ reason: 'test', amount: 20000 })
    expect(res.status).toBe(400)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    expect(mockReleaseRefundClaim).toHaveBeenCalled()
  })

  it('404 when booking not found', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockGetPrisma.mockReturnValue({
      booking: { findUnique: vi.fn(async () => null) },
    } as any)

    const res = await post({ reason: 'test', amount: 100 })
    expect(res.status).toBe(404)
  })

  it('409 when claim is not granted (already processing)', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: false, claimToken: 'other-token', existingProgress: null })
    prismaWith(buildBooking())

    const res = await post({ reason: 'test', amount: 100 })
    expect(res.status).toBe(409)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
  })

  it('409 when no payable payments found', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking({ payments: [] }))

    const res = await post({ reason: 'test', amount: 100 })
    expect(res.status).toBe(409)
    expect(mockReleaseRefundClaim).toHaveBeenCalled()
  })

  it('full refund: transitions to REFUNDED, calls Paystack once per payment', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking())

    const res = await post({ reason: 'item not delivered', amount: 10000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.message).toBe('Manual refund processed')
    expect(body.booking.status).toBe('REFUNDED')
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 1000000, expect.any(String), undefined, false)
    expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })

  it('partial failure: releases claim, returns 409, does NOT transition booking', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockRefundBookingPayment.mockResolvedValueOnce({ success: false, error: 'Paystack failed' })
    prismaWith(buildBooking())

    const res = await post({ reason: 'test', amount: 10000 })
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toContain('Refund incomplete')
    expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })

  it('retry skips already-refunded payment and completes', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({
      claimed: true,
      claimToken: 'token-new',
      existingProgress: {
        refunds: [{ paymentId: 'payment-1', amountPesewas: 500000, online: true, success: true }],
        refundLeft: 500000,
        complete: false,
      },
    })
    mockRefundBookingPayment.mockResolvedValue({ success: true })
    prismaWith(buildBooking({ payments: [
      paidPayment({ id: 'payment-1', amount: 10000, refundedAmount: 10000 }),
      paidPayment({ id: 'payment-2', amount: 10000, refundedAmount: 0 }),
    ] }))

    const res = await post({ reason: 'retry', amount: 10000 })
    expect(res.status).toBe(200)
    // payment-1 skipped (already in progress), payment-2 refunded for remaining 500000.
    expect(mockRefundBookingPayment).toHaveBeenCalledTimes(1)
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-2', 500000, expect.any(String), undefined, false)
    expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })

  it('offline payment refunds without Paystack', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking({ payments: [offlinePayment()] }))

    const res = await post({ reason: 'cash refund', amount: 10000 })
    expect(res.status).toBe(200)
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-offline', 1000000, expect.any(String), undefined, true)
  })

  it('notifies both customer and vendor', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking())

    await post({ reason: 'test', amount: 10000 })
    expect(mockCreateNotification).toHaveBeenCalledWith('customer-1', expect.anything(), 'Refund Processed', expect.any(String))
    expect(mockCreateNotification).toHaveBeenCalledWith('vendor-1', expect.anything(), 'Refund Processed', expect.any(String))
  })

  it('writes audit log after successful refund', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking())

    await post({ reason: 'test', amount: 10000 })
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ORDER_REFUNDED', entityId: 'booking-1' })
    )
  })

  function storedRefundClaimWithMoney(amount: number, progress: unknown) {
    return {
      id: 'claim-1',
      bookingId: 'booking-1',
      claimToken: null,
      claimedAt: null,
      intent: { outcome: 'REFUND', amount, reason: 'first', claimToken: 'token-old', claimedAt: now.toISOString() },
      progress,
    }
  }

  it('400 when stored intent amount differs after money was sent', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetRefundClaim.mockResolvedValue(
      storedRefundClaimWithMoney(1000000, { refunds: [{ paymentId: 'payment-1', amountPesewas: 1000000, online: true, success: true }], refundLeft: 0, complete: true }),
    )
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(true)
    prismaWith(buildBooking({ payments: [paidPayment()] }))

    const res = await post({ reason: 'changed', amount: 20000 })
    expect(res.status).toBe(400)
    expect(mockClaimRefundBooking).not.toHaveBeenCalled()
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    expect(mockReleaseRefundClaim).not.toHaveBeenCalled()
    expect(mockUpdateRefundClaimProgress).not.toHaveBeenCalled()
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })

  it('200 when stored intent amount matches after money was sent and no further Paystack call is made', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({
      claimed: true,
      claimToken: 'token-new',
      existingProgress: { refunds: [{ paymentId: 'payment-1', amountPesewas: 1000000, online: true, success: true }], refundLeft: 0, complete: true },
    })
    mockGetRefundClaim.mockResolvedValue(
      storedRefundClaimWithMoney(1000000, { refunds: [{ paymentId: 'payment-1', amountPesewas: 1000000, online: true, success: true }], refundLeft: 0, complete: true }),
    )
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(false)
    prismaWith(buildBooking())

    const res = await post({ reason: 'retry same', amount: 10000 })
    expect(res.status).toBe(200)
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })

  it('400 on changed retry after partial failure released the claim, and changes nothing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetRefundClaim.mockResolvedValue(
      storedRefundClaimWithMoney(1000000, { refunds: [{ paymentId: 'payment-1', amountPesewas: 400000, online: true, success: true }], refundLeft: 600000, complete: false }),
    )
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(true)
    prismaWith(buildBooking())

    const res = await post({ reason: 'changed retry', amount: 20000 })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('different')
    expect(mockClaimRefundBooking).not.toHaveBeenCalled()
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    expect(mockReleaseRefundClaim).not.toHaveBeenCalled()
    expect(mockUpdateRefundClaimProgress).not.toHaveBeenCalled()
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })

  it('accepts CANCELLED bookings: transitions to REFUNDED and keeps the claim row', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
    prismaWith(buildBooking({ status: 'CANCELLED', cancellationReason: 'Cancelled by vendor', payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] }))

    const res = await post({ reason: 'vendor cancelled', amount: 10000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.booking.status).toBe('REFUNDED')
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 1000000, expect.any(String), undefined, false)
    expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })

  it('accepts NO_SHOW bookings: transitions to REFUNDED and keeps the claim row', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockFindTransitionRule.mockReturnValue({ from: 'NO_SHOW', to: 'REFUNDED', actors: ['ADMIN'] })
    prismaWith(buildBooking({ status: 'NO_SHOW', vendorPenalties: [{ type: 'PROVIDER_NO_SHOW' }], payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] }))

    const res = await post({ reason: 'provider no-show', amount: 10000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.booking.status).toBe('REFUNDED')
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 1000000, expect.any(String), undefined, false)
    expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })

  it('keeps the claim row after a successful refund (release, never delete)', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockFindTransitionRule.mockReturnValue({ from: 'COMPLETED', to: 'REFUNDED', actors: ['ADMIN'] })
    prismaWith(buildBooking())

    const res = await post({ reason: 'customer satisfaction', amount: 10000 })
    expect(res.status).toBe(200)
    expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })

  describe('policy-owed guard', () => {
    const futureStart = new Date('2027-01-01T10:00:00Z').toISOString()

    function cancelledBooking(overrides: Record<string, unknown> = {}) {
      return buildBooking({
        status: 'CANCELLED',
        cancellationReason: 'Customer cancelled',
        policySnapshot: { cancelRefundPct: 50 },
        startAt: futureStart,
        payments: [paidPayment({ amount: 100, refundedAmount: 0 })],
        ...overrides,
      })
    }

    it('400 when amount exceeds the policy-owed refund without override', async () => {
      mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
      mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
      prismaWith(cancelledBooking())

      const res = await post({ reason: 'customer cancelled', amount: 100 })
      expect(res.status).toBe(400)
      const body = await res.json()
      expect(body.error).toContain('exceeds policy-owed refund')
      expect(mockRefundBookingPayment).not.toHaveBeenCalled()
      expect(mockReleaseRefundClaim).toHaveBeenCalled()
      expect(mockCreateAuditLog).not.toHaveBeenCalled()
    })

    it('200 when amount equals the policy-owed refund (no override needed)', async () => {
      mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
      mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
      prismaWith(cancelledBooking())

      const res = await post({ reason: 'customer cancelled', amount: 50 })
      expect(res.status).toBe(200)
      expect(mockRefundBookingPayment).toHaveBeenCalled()
      expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    })

    it('200 when override: true allows an amount above policy-owed and audits it', async () => {
      mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
      mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
      prismaWith(cancelledBooking())

      const res = await post({ reason: 'goodwill', amount: 100, override: true })
      expect(res.status).toBe(200)
      expect(mockRefundBookingPayment).toHaveBeenCalled()
      expect(mockCreateAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ORDER_REFUNDED', entityId: 'booking-1', afterData: expect.objectContaining({ override: true }) })
      )
      expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    })

    it('400 when amount exceeds policy-owed even if override is false', async () => {
      mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
      mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
      prismaWith(cancelledBooking())

      const res = await post({ reason: 'customer cancelled', amount: 100, override: false })
      expect(res.status).toBe(400)
      expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    })
  })

  it('409 when booking is already REFUNDED and nothing is owed: rejected before any Paystack call', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking({ status: 'REFUNDED', refundedAt: new Date(), payments: [paidPayment({ refundedAmount: 10000 })] }))

    const res = await post({ reason: 'retry refund', amount: 10000 })
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('Nothing owed on this already-refunded booking')
    // No Paystack call, no claim attempt: rejected at the guard.
    expect(mockRefundBookingPayment).not.toHaveBeenCalled()
    expect(mockClaimRefundBooking).not.toHaveBeenCalled()
    expect(mockReleaseRefundClaim).not.toHaveBeenCalled()
  })

  it('REFUNDED booking with a shortfall is retryable for the shortfall only, status stays REFUNDED', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockFindTransitionRule.mockReturnValue({ from: 'REFUNDED', to: 'REFUNDED', actors: ['ADMIN'] })
    // Booking is REFUNDED but the refund was rolled back: payment PAID, nothing confirmed, nothing pending.
    prismaWith(buildBooking({ status: 'REFUNDED', refundedAt: new Date(), payments: [paidPayment({ refundedAmount: 0 })] }))

    const res = await post({ reason: 'refund failed, retry shortfall', amount: 10000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.message).toBe('Manual refund processed')
    // Booking status is NOT changed by the retry.
    expect(body.booking.status).toBe('REFUNDED')
    // Only the shortfall (10000 GHS = 1000000 pesewas) is paid to Paystack.
    expect(mockRefundBookingPayment).toHaveBeenCalledWith('payment-1', 1000000, expect.any(String), undefined, false)
    expect(mockReleaseRefundClaim).toHaveBeenCalledWith('booking-1')
    expect(mockClearRefundClaim).not.toHaveBeenCalled()
  })
})
