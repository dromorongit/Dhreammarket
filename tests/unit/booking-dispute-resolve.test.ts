import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  txBookingDisputeUpdate: vi.fn(),
  txBookingFindUnique: vi.fn(),
  txBookingUpdate: vi.fn(),
  txHistoryCreate: vi.fn(),
  bookingPaymentFindMany: vi.fn(),
  bookingUpdate: vi.fn(),
  createNotification: vi.fn(),
  createAuditLog: vi.fn(),
  refundBookingPayment: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    $transaction: async (fn: any) => fn({
      $queryRaw: mocks.queryRaw,
      bookingDispute: { update: mocks.txBookingDisputeUpdate },
      booking: { findUnique: mocks.txBookingFindUnique, update: mocks.txBookingUpdate },
      bookingStatusHistory: { create: mocks.txHistoryCreate },
    }),
    bookingPayment: { findMany: mocks.bookingPaymentFindMany },
    booking: { update: mocks.bookingUpdate },
  }),
}))

vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: vi.fn().mockResolvedValue({ userId: 'admin_1', role: 'ADMIN' }),
}))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: () => () => ({ success: true }) }))
vi.mock('@/lib/notifications', () => ({ createNotification: mocks.createNotification }))
vi.mock('@/lib/audit-log', () => ({ createAuditLog: mocks.createAuditLog }))
vi.mock('@/lib/logger', () => ({ logError: vi.fn() }))
vi.mock('@/lib/booking/payments', () => ({ refundBookingPayment: mocks.refundBookingPayment }))

import { POST } from '@/app/api/admin/bookings/[id]/resolve-dispute/route'

function req(body: any) {
  return { json: async () => body, headers: new Headers(), cookies: { get: () => undefined } } as any
}

describe('admin resolve dispute', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createNotification.mockResolvedValue(undefined)
    mocks.createAuditLog.mockResolvedValue(undefined)
  })

  it('rejects resolving an already-resolved dispute (idempotent/double-resolve guard)', async () => {
    mocks.queryRaw.mockResolvedValue([{ id: 'disp_1', status: 'RESOLVED_VENDOR', bookingId: 'book_1' }])

    const res = await POST(req({ resolution: 'RESOLVED_CUSTOMER' }), { params: { id: 'book_1' } })
    const body = await res.json()

    expect(res.status).toBe(409)
    expect(body.error).toMatch(/already RESOLVED_VENDOR/)
    expect(mocks.txBookingDisputeUpdate).not.toHaveBeenCalled()
    expect(mocks.refundBookingPayment).not.toHaveBeenCalled()
  })

  it('resolves an OPEN dispute once and marks vendor-win booking completed', async () => {
    mocks.queryRaw.mockResolvedValue([{ id: 'disp_1', status: 'OPEN', bookingId: 'book_1' }])
    mocks.txBookingDisputeUpdate.mockResolvedValue({ id: 'disp_1', status: 'RESOLVED_VENDOR' })
    mocks.txBookingFindUnique.mockResolvedValue({ id: 'book_1', status: 'DISPUTED', customerId: 'cust_1', vendorId: 'vend_1', storeId: 'store_1', slot: { service: { title: 'Svc' } } })
    mocks.txBookingUpdate.mockResolvedValue({})
    mocks.txHistoryCreate.mockResolvedValue({})

    const res = await POST(req({ resolution: 'RESOLVED_VENDOR', adminNotes: 'no fault' }), { params: { id: 'book_1' } })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(mocks.txBookingDisputeUpdate).toHaveBeenCalledTimes(1)
    expect(mocks.txBookingUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'COMPLETED' } }))
  })
})
