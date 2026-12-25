import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'

vi.mock('@/lib/paystack', () => ({
  createPaystackRefund: vi.fn().mockResolvedValue({
    success: true,
    refund: { id: 'ps_refund_1', reference: 'rf_1', status: 'processed' },
  }),
  verifyPaystackPayment: vi.fn(),
}))
vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: vi.fn(),
}))

// Race test hits the migrated test database directly. Only Paystack and auth
// are mocked; Prisma, notifications, audit log, rate limiting and the state
// machine are real.
process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5433/dhream_test?sslmode=disable'

const isIntegrationEnabled = !!process.env.DATABASE_URL
const describeRace = isIntegrationEnabled ? describe : describe.skip

import { getPrisma } from '@/lib/prisma'
import { createPaystackRefund } from '@/lib/paystack'
import { requireAdmin } from '@/lib/adminAuth'
import { POST as resolveDispute } from '@/app/api/admin/disputes/[id]/resolve/route'
import { POST as refundBooking } from '@/app/api/admin/bookings/[id]/refund/route'

describeRace('race: dispute resolve vs admin refund on the same booking (real DB)', () => {
  let prisma: ReturnType<typeof getPrisma>
  let adminId: string
  let vendorId: string
  let customerId: string
  let storeId: string
  let serviceId: string
  let categoryId: string
  let slotId: string
  let bookingId: string
  let paymentId: string
  let disputeId: string

  beforeAll(async () => {
    prisma = getPrisma()

    const admin = await prisma.user.create({
      data: { email: `race-admin-${Date.now()}@test.com`, password: 'x', role: 'ADMIN' },
    })
    const vendor = await prisma.user.create({
      data: { email: `race-vendor-${Date.now()}@test.com`, password: 'x', role: 'VENDOR' },
    })
    const customer = await prisma.user.create({
      data: { email: `race-customer-${Date.now()}@test.com`, password: 'x', role: 'CUSTOMER' },
    })
    adminId = admin.id
    vendorId = vendor.id
    customerId = customer.id
    vi.mocked(requireAdmin).mockResolvedValue({ userId: adminId, role: 'ADMIN' } as any)

    const store = await prisma.store.create({
      data: { userId: vendorId, name: 'Race Store', slug: `race-store-${Date.now()}` },
    })
    storeId = store.id
    const category = await prisma.serviceCategory.create({
      data: { name: 'Race Cat', slug: `race-cat-${Date.now()}` },
    })
    categoryId = category.id
    const service = await prisma.service.create({
      data: {
        vendorId: storeId,
        categoryId: category.id,
        title: 'Race Service',
        slug: `race-svc-${Date.now()}`,
        status: 'PUBLISHED',
        bookingEnabled: true,
      },
    })
    serviceId = service.id
    const startAt = new Date('2027-01-15T10:00:00Z')
    const endAt = new Date(startAt.getTime() + 60 * 60 * 1000)
    const slot = await prisma.bookingSlot.create({
      data: {
        serviceId: service.id,
        vendorId,
        storeId: store.id,
        startAt,
        endAt,
        price: 10000,
        status: 'AVAILABLE',
      },
    })
    slotId = slot.id
    const booking = await prisma.booking.create({
      data: {
        slotId: slot.id,
        serviceId: service.id,
        customerId,
        vendorId,
        storeId: store.id,
        status: 'DISPUTED',
        source: 'ONLINE',
        totalAmount: 10000,
        currency: 'GHS',
        servicePrice: 10000,
        startAt,
        endAt,
      },
    })
    bookingId = booking.id
    const payment = await prisma.bookingPayment.create({
      data: {
        bookingId,
        type: 'DEPOSIT',
        amount: 10000,
        currency: 'GHS',
        status: 'PAID',
        reference: `race-ref-${Date.now()}`,
        paystackRef: `ps_ref_${Date.now()}`,
        refundedAmount: 0,
      },
    })
    paymentId = payment.id
    const dispute = await prisma.bookingDispute.create({
      data: { bookingId, status: 'OPEN', reason: 'POOR_QUALITY', description: 'item not delivered' },
    })
    disputeId = dispute.id
  })

  afterAll(async () => {
    await prisma.bookingRefundClaim.deleteMany({ where: { bookingId } }).catch(() => {})
    await prisma.bookingDispute.delete({ where: { id: disputeId } }).catch(() => {})
    await prisma.bookingPayment.delete({ where: { id: paymentId } }).catch(() => {})
    await prisma.booking.delete({ where: { id: bookingId } }).catch(() => {})
    await prisma.bookingSlot.delete({ where: { id: slotId } }).catch(() => {})
    await prisma.service.delete({ where: { id: serviceId } }).catch(() => {})
    await prisma.serviceCategory.delete({ where: { id: categoryId } }).catch(() => {})
    await prisma.store.delete({ where: { id: storeId } }).catch(() => {})
    await prisma.user.deleteMany({
      where: { id: { in: [adminId, vendorId, customerId] } },
    }).catch(() => {})
    await prisma.$disconnect()
  })

  function requestWith(body: unknown) {
    return {
      url: 'http://localhost/race',
      headers: new Headers(),
      json: async () => body,
    } as any
  }

  it('refunds exactly once when both POST handlers race on the same booking', async () => {
    vi.mocked(createPaystackRefund).mockClear()

    const resolvePromise = resolveDispute(
      requestWith({ outcome: 'CUSTOMER', notes: 'item not delivered' }),
      { params: { id: disputeId } },
    )
    const refundPromise = refundBooking(
      requestWith({ reason: 'admin refund', amount: 10000 }),
      { params: { id: bookingId } },
    )
    const [resolveRes, refundRes] = await Promise.all([resolvePromise, refundPromise])

    const statuses = [resolveRes.status, refundRes.status].sort()
    expect(statuses).toEqual([200, 409])

    // Only one side won the claim lock, so Paystack is hit exactly once.
    expect(vi.mocked(createPaystackRefund)).toHaveBeenCalledTimes(1)

    const freshBooking = await prisma.booking.findUnique({ where: { id: bookingId }, select: { status: true } })
    expect(freshBooking?.status).toBe('REFUNDED')

    const freshPayment = await prisma.bookingPayment.findUnique({ where: { id: paymentId } })
    expect(Number(freshPayment!.refundedAmount)).toBe(10000)

    const claims = await prisma.bookingRefundClaim.findMany({ where: { bookingId } })
    expect(claims.length).toBeLessThanOrEqual(1)
  })
})
