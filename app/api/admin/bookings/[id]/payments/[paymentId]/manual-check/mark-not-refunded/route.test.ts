import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

const auth = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
}))

vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: auth.requireAdmin,
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => (request: any) => ({ success: true })),
}))

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logError: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { createAuditLog } from '@/lib/audit-log'
import { POST } from '@/app/api/admin/bookings/[id]/payments/[paymentId]/manual-check/mark-not-refunded/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockCreateAuditLog = vi.mocked(createAuditLog)

let mockTxQueryRaw: any

function requestWith(body: unknown) {
  return {
    url: 'http://localhost/api/admin/bookings/booking-1/payments/payment-1/manual-check/mark-not-refunded',
    json: async () => body,
  } as any
}

const routeParams = { params: { id: 'booking-1', paymentId: 'payment-1' } }

const post = (body: unknown) => POST(requestWith(body), routeParams)

function manualCheckPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'payment-1',
    bookingId: 'booking-1',
    status: 'PAID',
    paystackRefundRef: 'paystack-refund-manual-check',
    refundedAmount: 100,
    refundPendingAmount: 30,
    ...overrides,
  } as any
}

function prismaWith(payment: any, queryRawResult: any[] = [{ id: 'payment-1' }]) {
  mockTxQueryRaw = vi.fn(async () => queryRawResult)
  mockGetPrisma.mockReturnValue({
    bookingPayment: {
      findUnique: vi.fn(async () => payment),
    },
    $queryRaw: mockTxQueryRaw,
    $transaction: vi.fn(async (fn: any) => {
      const tx = {
        $queryRaw: mockTxQueryRaw,
      }
      return fn(tx)
    }),
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('POST /api/admin/bookings/[id]/payments/[paymentId]/manual-check/mark-not-refunded', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const res = await post({ note: 'Paystack shows not refunded', confirm: true })
    expect(res.status).toBe(401)
  })

  it('400 when note is missing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    expect((await post({ confirm: true })).status).toBe(400)
    expect((await post({ note: '   ', confirm: true })).status).toBe(400)
  })

  it('400 when not confirmed', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    expect((await post({ note: 'Paystack shows not refunded' })).status).toBe(400)
  })

  it('404 when payment is not found for this booking', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith(null)
    const res = await post({ note: 'Paystack shows not refunded', confirm: true })
    expect(res.status).toBe(404)
  })

  it('200 releases the reservation, clears the flag and audits it', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith(manualCheckPayment())

    const res = await post({ note: 'Paystack shows no refund for REF123', confirm: true })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.message).toBe('Reservation released and manual check cleared')
    expect(body.alreadyCleared).toBe(false)
    expect(body.paymentId).toBe('payment-1')

    // The conditional update ran against the manual-check payment.
    expect(mockGetPrisma().$queryRaw).toHaveBeenCalled()

    // Audit logged with the released amount (only the pending slice).
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'PAYMENT_RESERVATION_RELEASED',
        entityId: 'booking-1',
        afterData: expect.objectContaining({ note: 'Paystack shows no refund for REF123', releasedAmount: 30 }),
      })
    )
  })

  it('is idempotent: a second click / another admin finds nothing to clear', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    // The flag is already cleared: nothing matches.
    prismaWith(manualCheckPayment({ paystackRefundRef: null }), [])

    const res = await post({ note: 'Paystack shows not refunded', confirm: true })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.alreadyCleared).toBe(true)
    expect(body.message).toBe('Already cleared')
    // No audit on the no-op path.
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
  })

  it('releases only the pending slice, keeping earlier confirmed refunds intact', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    // refundedAmount=100 (60 confirmed earlier + 40 pending), refundPendingAmount=40.
    // mark-not-refunded must release only the 40 pending slice, keeping 60 confirmed.
    prismaWith(manualCheckPayment({ refundedAmount: 100, refundPendingAmount: 40 }))

    const res = await post({ note: 'Paystack shows not refunded for the pending part', confirm: true })
    expect(res.status).toBe(200)

    // The SQL released only refundPendingAmount: refundedAmount = refundedAmount - refundPendingAmount.
    const sql = mockTxQueryRaw.mock.calls[0][0].strings.join('')
    expect(sql).toContain('"refundedAmount" = GREATEST("refundedAmount" - "refundPendingAmount", 0)')
    expect(sql).toContain('"refundPendingAmount" = 0')

    // Audit logged with only the pending slice (40), not the full refundedAmount (100).
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        afterData: expect.objectContaining({ releasedAmount: 40 }),
      })
    )
  })
})
