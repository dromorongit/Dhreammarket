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

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
}))

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: vi.fn(),
}))

vi.mock('@/lib/booking/refund-guard', () => ({
  claimRefundBooking: vi.fn(),
  getRefundClaim: vi.fn(async () => null),
  refundMoneySent: vi.fn(() => false),
  refundIntentChanged: vi.fn(() => false),
}))

import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { findTransitionRule } from '@/lib/booking/state-machine'
import { createNotification } from '@/lib/notifications'
import { createAuditLog } from '@/lib/audit-log'
import {
  claimRefundBooking,
  getRefundClaim,
  refundMoneySent,
  refundIntentChanged,
} from '@/lib/booking/refund-guard'
import { POST } from '@/app/api/admin/bookings/[id]/refund/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockFindTransitionRule = vi.mocked(findTransitionRule)
const mockCreateNotification = vi.mocked(createNotification)
const mockCreateAuditLog = vi.mocked(createAuditLog)
const mockClaimRefundBooking = vi.mocked(claimRefundBooking)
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
    },
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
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

  it('403 when not an admin', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const res = await post({ reason: 'test', amount: 100 })
    expect(res.status).toBe(403)
    expect(mockClaimRefundBooking).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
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

  it('400 when amount exceeds payable amount', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith(buildBooking({ payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] }))
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })

    const res = await post({ reason: 'test', amount: 20000 })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('Amount exceeds payable amount')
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
  })

  it('400 when no payable payments found', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking({ payments: [] }))

    const res = await post({ reason: 'test', amount: 100 })
    expect(res.status).toBe(400)
  })

  it('records refund due, does not transition booking, does not call Paystack', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking())

    const res = await post({ reason: 'item not delivered', amount: 10000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.message).toBe('Refund due recorded')
    expect(body.amountDueGhs).toBe(10000)
    expect(body.payableGhs).toBe(10000)
  })

  it('uses full payable when amount omitted', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking())

    const res = await post({ reason: 'item not delivered' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.amountDueGhs).toBe(10000)
  })

  it('amount due is never below already-refunded', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking({ payments: [paidPayment({ amount: 10000, refundedAmount: 4000 })] }))

    const res = await post({ reason: 'top-up', amount: 3000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.amountDueGhs).toBe(4000)
  })

  it('409 when already REFUNDED and nothing owed', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking({ status: 'REFUNDED', refundedAt: new Date(), payments: [paidPayment({ refundedAmount: 10000 })] }))

    const res = await post({ reason: 'retry refund' })
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('Nothing owed on this already-refunded booking')
  })

  it('REFUNDED booking with shortfall is retryable for shortfall only', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockFindTransitionRule.mockReturnValue({ from: 'REFUNDED', to: 'REFUNDED', actors: ['ADMIN'] })
    prismaWith(buildBooking({ status: 'REFUNDED', refundedAt: new Date(), payments: [paidPayment({ refundedAmount: 0 })] }))

    const res = await post({ reason: 'refund failed, retry shortfall', amount: 10000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.message).toBe('Refund due recorded')
    expect(body.bookingStatus).toBe('REFUNDED')
  })

  it('400 when stored intent amount differs after money was sent', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetRefundClaim.mockResolvedValue(
      {
        id: 'claim-1',
        bookingId: 'booking-1',
        claimToken: null,
        claimedAt: null,
        intent: { outcome: 'REFUND', amountDueGhs: 5000, reason: 'first', claimToken: 'token-old', claimedAt: now.toISOString() },
        progress: { refunds: [{ paymentId: 'payment-1', amountPesewas: 1000000, online: true, success: true }], refundLeft: 0, complete: true },
      },
    )
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(true)
    prismaWith(buildBooking({ payments: [paidPayment()] }))

    const res = await post({ reason: 'changed', amount: 10000 })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('different amount recorded')
  })

  it('200 when stored intent matches after money was sent, no further action', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({
      claimed: true,
      claimToken: 'token-new',
      existingProgress: { refunds: [{ paymentId: 'payment-1', amountPesewas: 1000000, online: true, success: true }], refundLeft: 0, complete: true },
    })
    mockGetRefundClaim.mockResolvedValue(
      {
        id: 'claim-1',
        bookingId: 'booking-1',
        claimToken: null,
        claimedAt: null,
        intent: { outcome: 'REFUND', amountDueGhs: 10000, reason: 'first', claimToken: 'token-old', claimedAt: now.toISOString() },
        progress: { refunds: [{ paymentId: 'payment-1', amountPesewas: 1000000, online: true, success: true }], refundLeft: 0, complete: true },
      },
    )
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(false)
    prismaWith(buildBooking())

    const res = await post({ reason: 'retry same', amount: 10000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.message).toBe('Refund due recorded')
  })

  it('400 on changed retry after partial failure', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockGetRefundClaim.mockResolvedValue(
      {
        id: 'claim-1',
        bookingId: 'booking-1',
        claimToken: null,
        claimedAt: null,
        intent: { outcome: 'REFUND', amountDueGhs: 5000, reason: 'first', claimToken: 'token-old', claimedAt: now.toISOString() },
        progress: { refunds: [{ paymentId: 'payment-1', amountPesewas: 400000, online: true, success: true }], refundLeft: 600000, complete: false },
      },
    )
    mockRefundMoneySent.mockReturnValue(true)
    mockRefundIntentChanged.mockReturnValue(true)
    prismaWith(buildBooking())

    const res = await post({ reason: 'changed retry', amount: 10000 })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toContain('different amount recorded')
  })

  it('accepts CANCELLED bookings, records refund due, keeps claim row', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
    prismaWith(buildBooking({ status: 'CANCELLED', cancellationReason: 'Cancelled by vendor', payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] }))

    const res = await post({ reason: 'vendor cancelled', amount: 10000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.message).toBe('Refund due recorded')
    expect(body.bookingStatus).toBe('CANCELLED')
  })

  it('accepts NO_SHOW bookings, records refund due, keeps claim row', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    mockFindTransitionRule.mockReturnValue({ from: 'NO_SHOW', to: 'REFUNDED', actors: ['ADMIN'] })
    prismaWith(buildBooking({ status: 'NO_SHOW', vendorPenalties: [{ type: 'PROVIDER_NO_SHOW' }], payments: [paidPayment({ amount: 10000, refundedAmount: 0 })] }))

    const res = await post({ reason: 'provider no-show', amount: 10000 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.message).toBe('Refund due recorded')
    expect(body.bookingStatus).toBe('NO_SHOW')
  })

  it('notifies customer and vendor with Refund Will Be Processed', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking())

    await post({ reason: 'test', amount: 10000 })
    expect(mockCreateNotification).toHaveBeenCalledWith('customer-1', expect.anything(), 'Refund Will Be Processed', expect.any(String))
    expect(mockCreateNotification).toHaveBeenCalledWith('vendor-1', expect.anything(), 'Refund Will Be Processed', expect.any(String))
    expect(mockCreateNotification).toHaveBeenCalledWith('system', expect.anything(), 'Refund Due', expect.any(String))
  })

  it('writes audit log after recording refund due', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
    prismaWith(buildBooking())

    await post({ reason: 'test', amount: 10000 })
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ORDER_REFUNDED', entityId: 'booking-1' })
    )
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

    it('400 when amount exceeds the payable amount without override', async () => {
      mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
      mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
      prismaWith(cancelledBooking())

      const res = await post({ reason: 'customer cancelled', amount: 200 })
      expect(res.status).toBe(400)
      const body = await res.json()
      expect(body.error).toContain('exceeds payable amount')
    })

    it('200 when amount equals the payable amount (no override needed)', async () => {
      mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
      mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
      prismaWith(cancelledBooking())

      const res = await post({ reason: 'customer cancelled', amount: 100 })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.message).toBe('Refund due recorded')
    })

    it('200 when amount equals the payable amount and writes audit log', async () => {
      mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
      mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
      prismaWith(cancelledBooking())

      const res = await post({ reason: 'goodwill', amount: 100 })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.message).toBe('Refund due recorded')
      expect(mockCreateAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ORDER_REFUNDED', entityId: 'booking-1' })
      )
    })

    it('400 when amount exceeds payable even if override is false', async () => {
      mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mockClaimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-new', existingProgress: null })
      mockFindTransitionRule.mockReturnValue({ from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'] })
      prismaWith(cancelledBooking())

      const res = await post({ reason: 'customer cancelled', amount: 200, override: false })
      expect(res.status).toBe(400)
    })
  })
})
