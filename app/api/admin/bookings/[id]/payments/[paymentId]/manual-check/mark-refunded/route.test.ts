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
import { POST } from '@/app/api/admin/bookings/[id]/payments/[paymentId]/manual-check/mark-refunded/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockCreateAuditLog = vi.mocked(createAuditLog)

let mockTxQueryRaw: any

function requestWith(body: unknown) {
  return {
    url: 'http://localhost/api/admin/bookings/booking-1/payments/payment-1/manual-check/mark-refunded',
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
    booking: {
      update: vi.fn(async () => ({ id: 'booking-1', status: 'REFUNDED', refundedAt: new Date() })),
    },
    $transaction: vi.fn(async (fn: any) => {
      const tx = {
        $queryRaw: mockTxQueryRaw,
        booking: { update: vi.fn(async () => ({ id: 'booking-1', status: 'REFUNDED', refundedAt: new Date() })) },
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

describe('POST /api/admin/bookings/[id]/payments/[paymentId]/manual-check/mark-refunded', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const res = await post({ note: 'Paystack shows refunded', confirm: true })
    expect(res.status).toBe(401)
  })

  it('403 for a non-admin', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const res = await post({ note: 'Paystack shows refunded', confirm: true })
    expect(res.status).toBe(403)
  })

  it('400 when note is missing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    expect((await post({ confirm: true })).status).toBe(400)
    expect((await post({ note: '   ', confirm: true })).status).toBe(400)
  })

  it('400 when not confirmed', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    expect((await post({ note: 'Paystack shows refunded' })).status).toBe(400)
    expect((await post({ note: 'Paystack shows refunded', confirm: false })).status).toBe(400)
  })

  it('404 when payment is not found for this booking', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith(null)
    const res = await post({ note: 'Paystack shows refunded', confirm: true })
    expect(res.status).toBe(404)
  })

  it('200 marks the payment refunded, corrects the booking to REFUNDED and audits it', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith(manualCheckPayment())

    const res = await post({ note: 'Paystack refunded tx REF123', confirm: true })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.message).toBe('Payment marked refunded')
    expect(body.alreadyResolved).toBe(false)
    expect(body.paymentId).toBe('payment-1')

    // The conditional update ran against the manual-check payment.
    expect(mockGetPrisma().$queryRaw).toHaveBeenCalled()

    // refundPendingAmount is cleared to 0 (admin attests Paystack already refunded).
    const sql = mockTxQueryRaw.mock.calls[0][0].strings.join('')
    expect(sql).toContain('"refundPendingAmount" = 0')

    // Booking status corrected.
    expect(mockGetPrisma().booking.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'booking-1' }, data: expect.objectContaining({ status: 'REFUNDED' }) })
    )

    // Audit logged.
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'PAYMENT_MARKED_REFUNDED',
        entityId: 'booking-1',
        afterData: expect.objectContaining({ note: 'Paystack refunded tx REF123' }),
      })
    )
  })

  it('is idempotent: a second click / another admin finds nothing to update', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    // The payment is no longer flagged for a manual check: nothing matches.
    prismaWith(manualCheckPayment({ paystackRefundRef: null, status: 'REFUNDED' }), [])

    const res = await post({ note: 'Paystack shows refunded', confirm: true })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.alreadyResolved).toBe(true)
    expect(body.message).toBe('Already resolved')
    // No booking update or audit on the no-op path.
    expect(mockGetPrisma().booking.update).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
  })
})
