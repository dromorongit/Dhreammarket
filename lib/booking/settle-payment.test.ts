import { describe, it, expect, beforeAll, afterAll, vi, afterEach } from 'vitest'
import { Prisma } from '@prisma/client'
import type { PaystackVerifyResponse } from '@/lib/paystack'
import { NextRequest } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { settleBookingPayment } from './settle-payment'
import { detectOwedBookings } from './refunds-owed'
import { getPayoutEligibleBookings } from './payouts'

vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn() }))
vi.mock('./notify', () => ({
  sendBookingConfirmedNotification: vi.fn(),
  sendBookingCancelledNotification: vi.fn(),
}))
vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: vi.fn(),
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => (request: any) => ({ success: true })),
}))
vi.mock('@/lib/audit-log', () => ({
  createAuditLog: vi.fn(),
}))

import { createNotification } from '@/lib/notifications'
import { sendBookingConfirmedNotification, sendBookingCancelledNotification } from './notify'
import { requireAdmin } from '@/lib/adminAuth'
import { createAuditLog } from '@/lib/audit-log'
import { POST as markRefundedRoute } from '@/app/api/admin/bookings/[id]/refund/mark/route'

const mCreateNotification = vi.mocked(createNotification)
const mConfirmed = vi.mocked(sendBookingConfirmedNotification)
const mCancelled = vi.mocked(sendBookingCancelledNotification)
const mRequireAdmin = vi.mocked(requireAdmin)
const mCreateAuditLog = vi.mocked(createAuditLog)

const isIntegrationEnabled = process.env.ALLOW_DB_TESTS === '1'
const describeIntegration = isIntegrationEnabled ? describe : describe.skip

function requireLocalDatabase(): void {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set')
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('DATABASE_URL is not a valid URL')
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error('DATABASE_URL is not a PostgreSQL URL')
  }
  const host = parsed.hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error('refusing to run settle-payment tests against a non-local DATABASE_URL host')
  }
}

// REQUEST mode is decided today by comparing the service/snapshot booking mode
// to the literal 'REQUEST':
//   lib/booking/payments-webhook.ts:272-273:
//     const bookingMode = payment.booking.service?.bookingMode ?? 'INSTANT'
//     const newBookingStatus = bookingMode === 'REQUEST' ? 'PENDING' : 'CONFIRMED'
//   lib/booking/settle-payment.ts:
//     const bookingMode = booking.service?.bookingMode ?? 'INSTANT'
//     if (bookingMode === 'REQUEST') { return { action: 'PAID_ONLY' } }

describeIntegration('settleBookingPayment (real DB)', () => {
  let prisma!: ReturnType<typeof getPrisma>

  beforeAll(async () => {
    if (!isIntegrationEnabled) return
    requireLocalDatabase()
    prisma = getPrisma()
  })

  afterAll(async () => {
    if (!isIntegrationEnabled) return
    await prisma.$disconnect()
  })

  function paystackResult(amountPesewas = 10000, status = 'success'): PaystackVerifyResponse {
    return {
      status: true,
      message: 'Verification successful',
      data: {
        reference: 'PS-SP-x',
        amount: amountPesewas,
        currency: 'GHS',
        status,
        customer: { email: 'customer@test.com', first_name: 'Jane', last_name: 'Doe', phone: null },
        metadata: {},
      },
    }
  }

  async function createFixtures() {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const vendorUser = await prisma.user.create({
      data: { email: `sp_vendor_${suffix}@test.com`, password: 'password123', role: 'VENDOR' },
    })
    await prisma.profile.create({ data: { userId: vendorUser.id, firstName: 'S', lastName: 'Vendor' } })
    const adminUser = await prisma.user.create({
      data: { email: `sp_admin_${suffix}@test.com`, password: 'password123', role: 'ADMIN' },
    })
    const store = await prisma.store.create({
      data: { userId: vendorUser.id, name: `Settle Store ${suffix}`, slug: `settle-store-${suffix}` },
    })
    const category = await prisma.serviceCategory.create({
      data: { name: `Settle Category ${suffix}`, slug: `settle-category-${suffix}` },
    })
    const service = await prisma.service.create({
      data: {
        vendorId: store.id,
        categoryId: category.id,
        title: `Settle Service ${suffix}`,
        slug: `settle-service-${suffix}`,
        startingPrice: new Prisma.Decimal('100.00'),
        pricingType: 'FIXED_PRICE',
        deliveryType: 'ONLINE',
        availabilityStatus: 'AVAILABLE',
        isActive: true,
        status: 'PUBLISHED',
        durationMins: 60,
        bookingMode: 'INSTANT',
        bookingEnabled: true,
      },
    })
    const startAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    const endAt = new Date(startAt.getTime() + 60 * 60 * 1000)
    const slot = await prisma.bookingSlot.create({
      data: {
        serviceId: service.id,
        vendorId: vendorUser.id,
        storeId: store.id,
        startAt,
        endAt,
        capacity: 1,
        bookedCount: 0,
        price: new Prisma.Decimal('100.00'),
        currency: 'GHS',
        status: 'AVAILABLE',
      },
    })
    const customerUser = await prisma.user.create({
      data: { email: `sp_customer_${suffix}@test.com`, password: 'password123', role: 'CUSTOMER' },
    })
    await prisma.profile.create({ data: { userId: customerUser.id, firstName: 'S', lastName: 'Customer' } })
    const booking = await prisma.booking.create({
      data: {
        slotId: slot.id,
        serviceId: service.id,
        customerId: customerUser.id,
        vendorId: vendorUser.id,
        storeId: store.id,
        quantity: 1,
        totalAmount: new Prisma.Decimal('100.00'),
        currency: 'GHS',
        status: 'PENDING',
        source: 'ONLINE',
        startAt,
        endAt,
        servicePrice: new Prisma.Decimal('100.00'),
        policySnapshot: Prisma.DbNull,
      },
    })
    const payment = await prisma.bookingPayment.create({
      data: {
        bookingId: booking.id,
        type: 'DEPOSIT',
        amount: new Prisma.Decimal('100.00'),
        currency: 'GHS',
        status: 'PENDING',
        reference: `PAY-SP-${suffix}`,
        paystackRef: `PS-SP-${suffix}`,
      },
    })
    await prisma.bookingSlot.update({ where: { id: slot.id }, data: { bookedCount: 1 } })
    return { vendorUser, adminUser, customerUser, store, service, category, slot, booking, payment }
  }

  type FixtureIds = {
    vendorUser: string
    adminUser: string
    customerUser: string
    booking: string
    payment: string
    slot: string
    service: string
    store: string
    category: string
    // A second customer/booking created by an individual test (e.g. a slot
    // contender). Cleaned up in afterEach alongside the main fixture.
    otherCustomer?: string
    otherBooking?: string
  }

  async function cleanup(ids: FixtureIds) {
    // Delete otherBooking before its slot (the slot may be shared).
    if (ids.otherBooking) {
      await prisma.bookingRefundClaim.deleteMany({ where: { bookingId: ids.otherBooking } })
      await prisma.bookingPayment.deleteMany({ where: { bookingId: ids.otherBooking } })
      await prisma.bookingStatusHistory.deleteMany({ where: { bookingId: ids.otherBooking } })
      await prisma.booking.delete({ where: { id: ids.otherBooking } })
    }
    if (ids.otherCustomer) {
      await prisma.profile.deleteMany({ where: { userId: ids.otherCustomer } })
      await prisma.user.delete({ where: { id: ids.otherCustomer } })
    }

    await prisma.bookingRefundClaim.deleteMany({ where: { bookingId: ids.booking } })
    await prisma.bookingPayment.deleteMany({ where: { bookingId: ids.booking } })
    await prisma.bookingStatusHistory.deleteMany({ where: { bookingId: ids.booking } })
    await prisma.booking.delete({ where: { id: ids.booking } })
    await prisma.bookingSlot.delete({ where: { id: ids.slot } })
    await prisma.service.delete({ where: { id: ids.service } })
    await prisma.store.delete({ where: { id: ids.store } })
    await prisma.serviceCategory.delete({ where: { id: ids.category } })
    await prisma.profile.deleteMany({ where: { userId: ids.vendorUser } })
    await prisma.profile.deleteMany({ where: { userId: ids.adminUser } })
    await prisma.profile.deleteMany({ where: { userId: ids.customerUser } })
    await prisma.user.delete({ where: { id: ids.vendorUser } })
    await prisma.user.delete({ where: { id: ids.adminUser } })
    await prisma.user.delete({ where: { id: ids.customerUser } })
  }

  function snapshot(booking: any) {
    return {
      id: booking.id,
      status: booking.status,
      startAt: booking.startAt,
      cancelledAt: booking.cancelledAt,
      noShowAt: booking.noShowAt,
      cancellationReason: booking.cancellationReason,
      policySnapshot: booking.policySnapshot,
      currency: booking.currency,
      createdAt: booking.createdAt,
      service: { title: booking.service?.title ?? '' },
      customer: {
        id: booking.customer?.id ?? null,
        email: booking.customer?.email ?? '',
        profile: {
          firstName: booking.customer?.profile?.firstName ?? null,
          lastName: booking.customer?.profile?.lastName ?? null,
        },
      },
      vendor: {
        id: booking.vendor.id,
        email: booking.vendor.email,
        profile: {
          firstName: booking.vendor.profile?.firstName ?? null,
          lastName: booking.vendor.profile?.lastName ?? null,
        },
      },
      store: { name: booking.store?.name ?? '' },
      payments: booking.payments.map((p: any) => ({
        id: p.id,
        status: p.status,
        amount: p.amount,
        refundedAmount: p.refundedAmount,
        paystackRefundRef: p.paystackRefundRef,
        unapplied: p.unapplied,
        reference: p.reference,
        paystackRef: p.paystackRef,
      })),
      refundClaims: booking.refundClaims.map((c: any) => ({ intent: c.intent, progress: c.progress })),
      vendorPenalties: [],
    }
  }

  describeIntegration('each settlement case', () => {
    let f: { vendorUser: { id: string }; adminUser: { id: string }; customerUser: { id: string }; store: { id: string }; service: { id: string }; category: { id: string }; slot: { id: string }; booking: { id: string; startAt: Date; endAt: Date }; payment: { id: string; reference: string }; otherCustomer?: { id: string }; otherBooking?: { id: string } } | null = null

    afterEach(async () => {
      const current = f
      f = null
      if (current) {
        await cleanup({
          vendorUser: current.vendorUser.id,
          adminUser: current.adminUser.id,
          customerUser: current.customerUser.id,
          booking: current.booking.id,
          payment: current.payment.id,
          slot: current.slot.id,
          service: current.service.id,
          store: current.store.id,
          category: current.category.id,
          otherCustomer: current.otherCustomer?.id ?? undefined,
          otherBooking: current.otherBooking?.id ?? undefined,
        })
      }
      vi.clearAllMocks()
    })

    it('payment already PAID: no-op', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()
      await prisma.bookingPayment.update({ where: { id: f.payment.id }, data: { status: 'PAID', paidAt: new Date() } })

      const result = await settleBookingPayment(f.payment.reference, paystackResult())

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('NO_OP')
      expect(result.settled).toBe(true)
      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('PAID')
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('PENDING')
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.bookedCount).toBe(1)
      expect(mConfirmed).not.toHaveBeenCalled()
      expect(mCancelled).not.toHaveBeenCalled()
      expect(mCreateNotification).not.toHaveBeenCalled()
    })

    it.each([
      'pending',
      'ongoing',
      'processing',
      'queued',
      'abandoned',
    ])('in-flight paystack status %s: change nothing', async (status) => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()

      const result = await settleBookingPayment(f.payment.reference, paystackResult(10000, status))

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('UNCHANGED')
      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('PENDING')
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('PENDING')
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.bookedCount).toBe(1)
    })

    it('failed paystack while awaiting payment: cancel and release slot once', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()

      const result = await settleBookingPayment(f.payment.reference, paystackResult(10000, 'failed'))

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('CANCELLED_AND_RELEASED')
      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('FAILED')
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('CANCELLED')
      expect(booking.cancellationReason).toBe('Payment failed')
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.bookedCount).toBe(0)
      expect(slot.status).toBe('AVAILABLE')
    })

    it('success, right amount and currency, awaiting payment: PAID and confirm', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()

      const result = await settleBookingPayment(f.payment.reference, paystackResult())

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('PAID_AND_CONFIRMED')
      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('PAID')
      expect(payment.unapplied).toBe(false)
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('CONFIRMED')
      expect(booking.confirmedAt).not.toBeNull()
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.bookedCount).toBe(1)
      expect(mConfirmed).toHaveBeenCalledTimes(1)
    })

    it('wrong amount on a PENDING booking: cancel, release slot, PAID + unapplied', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()

      const result = await settleBookingPayment(f.payment.reference, paystackResult(12000))

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('PAID_UNAPPLIED')
      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('PAID')
      expect(payment.unapplied).toBe(true)
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('CANCELLED')
      expect(booking.cancellationReason).toContain('Amount or currency mismatch')
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.bookedCount).toBe(0)
      expect(slot.status).toBe('AVAILABLE')
      expect(mCancelled).toHaveBeenCalledTimes(1)
      expect(mConfirmed).not.toHaveBeenCalled()
    })

    it('success after hold-expiry cancellation, slot free and future: retake and confirm', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()
      const cancelledAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
      await prisma.booking.update({
        where: { id: f.booking.id },
        data: { status: 'CANCELLED', cancelledAt, cancellationReason: 'Hold expired after 15 minutes without payment' },
      })
      await prisma.bookingStatusHistory.create({
        data: { bookingId: f.booking.id, status: 'CANCELLED', changedBy: f.customerUser.id, actorType: 'CUSTOMER', notes: 'hold expired' },
      })
      await prisma.bookingSlot.update({ where: { id: f.slot.id }, data: { bookedCount: 0, status: 'AVAILABLE' } })

      const result = await settleBookingPayment(f.payment.reference, paystackResult())

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('RETAKEN_AND_CONFIRMED')
      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('PAID')
      expect(payment.unapplied).toBe(false)
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('CONFIRMED')
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.bookedCount).toBe(1)
      expect(mConfirmed).toHaveBeenCalledTimes(1)
    })

    it('REQUEST-mode retake goes to PENDING for vendor approval, not CONFIRMED', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()
      // Switch to REQUEST mode: first payment would settle PAID_ONLY, booking stays PENDING.
      await prisma.service.update({
        where: { id: f.service.id },
        data: { bookingMode: 'REQUEST' },
      })
      const cancelledAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
      await prisma.booking.update({
        where: { id: f.booking.id },
        data: { status: 'CANCELLED', cancelledAt, cancellationReason: 'Hold expired after 15 minutes without payment' },
      })
      await prisma.bookingStatusHistory.create({
        data: { bookingId: f.booking.id, status: 'CANCELLED', changedBy: f.customerUser.id, actorType: 'CUSTOMER', notes: 'hold expired' },
      })
      await prisma.bookingSlot.update({ where: { id: f.slot.id }, data: { bookedCount: 0, status: 'AVAILABLE' } })

      const result = await settleBookingPayment(f.payment.reference, paystackResult())

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('RETAKEN_AND_CONFIRMED')
      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('PAID')
      expect(payment.unapplied).toBe(false)
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      // REQUEST mode: slot is retaken but booking stays PENDING for vendor approval.
      expect(booking.status).toBe('PENDING')
      expect(booking.confirmedAt).toBeNull()
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.bookedCount).toBe(1)
      // No confirmed notification for REQUEST-mode retake (vendor must approve first).
      expect(mConfirmed).not.toHaveBeenCalled()
    })

    it('success after hold-expiry cancellation but slot not free/future: PAID + unapplied, booking undisturbed', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()
      const cancelledAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
      await prisma.booking.update({
        where: { id: f.booking.id },
        data: { status: 'CANCELLED', cancelledAt, cancellationReason: 'Payment failed' },
      })
      await prisma.bookingSlot.update({ where: { id: f.slot.id }, data: { status: 'PAST' } })

      const result = await settleBookingPayment(f.payment.reference, paystackResult())

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('PAID_UNAPPLIED')
      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('PAID')
      expect(payment.unapplied).toBe(true)
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('CANCELLED')
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.status).toBe('PAST')
    })

    it('another customer holds the slot: retake rejected, PAID + unapplied, slot untouched', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()
      const cancelledAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
      await prisma.booking.update({
        where: { id: f.booking.id },
        data: { status: 'CANCELLED', cancelledAt, cancellationReason: 'Payment failed' },
      })
      await prisma.bookingSlot.update({ where: { id: f.slot.id }, data: { bookedCount: 0, status: 'AVAILABLE' } })

      // Another customer holds the same slot (bookedCount at capacity).
      const otherCustomer = await prisma.user.create({
        data: { email: `sp_other_${Date.now()}@test.com`, password: 'password123', role: 'CUSTOMER' },
      })
      await prisma.profile.create({ data: { userId: otherCustomer.id, firstName: 'O', lastName: 'Other' } })
      const otherBooking = await prisma.booking.create({
        data: {
          slotId: f.slot.id,
          serviceId: f.service.id,
          customerId: otherCustomer.id,
          vendorId: f.vendorUser.id,
          storeId: f.store.id,
          quantity: 1,
          totalAmount: new Prisma.Decimal('100.00'),
          currency: 'GHS',
          status: 'CONFIRMED',
          confirmedAt: new Date(),
          source: 'ONLINE',
          startAt: f.booking.startAt,
          endAt: f.booking.endAt,
          servicePrice: new Prisma.Decimal('100.00'),
          policySnapshot: Prisma.DbNull,
        },
      })
      await prisma.bookingSlot.update({ where: { id: f.slot.id }, data: { bookedCount: 1, status: 'AVAILABLE' } })

      f.otherCustomer = otherCustomer
      f.otherBooking = otherBooking

      const result = await settleBookingPayment(f.payment.reference, paystackResult())

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('PAID_UNAPPLIED')
      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('PAID')
      expect(payment.unapplied).toBe(true)
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('CANCELLED')
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      // bookedCount + quantity (1 + 1) > capacity (1), so the slot is not retaken.
      expect(slot.bookedCount).toBe(1)
    })

    it('a second successful payment on a confirmed booking: PAID + unapplied, booking undisturbed', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()
      mRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mCreateAuditLog.mockReset()

      const first = await settleBookingPayment(f.payment.reference, paystackResult())
      expect(first.action).toBe('PAID_AND_CONFIRMED')
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('CONFIRMED')
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.bookedCount).toBe(1)

      const secondPayment = await prisma.bookingPayment.create({
        data: {
          bookingId: f.booking.id,
          type: 'DEPOSIT',
          amount: new Prisma.Decimal('100.00'),
          currency: 'GHS',
          status: 'PENDING',
          reference: `PAY-SP-2-${Date.now()}`,
          paystackRef: `PS-SP-2-${Date.now()}`,
        },
      })

      const result = await settleBookingPayment(secondPayment.reference, paystackResult())

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('PAID_UNAPPLIED')
      const second = (await prisma.bookingPayment.findUnique({ where: { id: secondPayment.id } }))!
      expect(second.status).toBe('PAID')
      expect(second.unapplied).toBe(true)
      expect(second.paidAt).not.toBeNull()
      const stillConfirmed = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(stillConfirmed.status).toBe('CONFIRMED')
      expect(stillConfirmed.confirmedAt).not.toBeNull()
      const untouchedSlot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(untouchedSlot.bookedCount).toBe(1)
      // The first payment confirmed the booking once; the duplicate must not
      // add another confirmation.
      expect(mConfirmed).toHaveBeenCalledTimes(1)
      expect(mCancelled).not.toHaveBeenCalled()
    })

    it('second charge on a paid REQUEST booking: PAID + unapplied duplicate, booking stays PENDING', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()
      mRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mCreateAuditLog.mockReset()

      // Switch the service to REQUEST mode: first payment settles PAID_ONLY and
      // the booking stays PENDING awaiting vendor confirmation.
      await prisma.service.update({
        where: { id: f.service.id },
        data: { bookingMode: 'REQUEST' },
      })
      await prisma.booking.update({
        where: { id: f.booking.id },
        data: { status: 'PENDING', confirmedAt: null },
      })
      await prisma.bookingPayment.update({
        where: { id: f.payment.id },
        data: { status: 'PENDING', paidAt: null },
      })

      const first = await settleBookingPayment(f.payment.reference, paystackResult())
      expect(first.action).toBe('PAID_ONLY')
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('PENDING')

      // A second successful payment lands on a booking that already has a PAID
      // payment: it is a duplicate, settled PAID + unapplied, booking undisturbed.
      const secondPayment = await prisma.bookingPayment.create({
        data: {
          bookingId: f.booking.id,
          type: 'DEPOSIT',
          amount: new Prisma.Decimal('100.00'),
          currency: 'GHS',
          status: 'PENDING',
          reference: `PAY-SP-REQ-2-${Date.now()}`,
          paystackRef: `PS-SP-REQ-2-${Date.now()}`,
        },
      })

      const result = await settleBookingPayment(secondPayment.reference, paystackResult())

      expect(result.error).toBeUndefined()
      expect(result.action).toBe('PAID_UNAPPLIED')
      const second = (await prisma.bookingPayment.findUnique({ where: { id: secondPayment.id } }))!
      expect(second.status).toBe('PAID')
      expect(second.unapplied).toBe(true)
      const stillPending = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(stillPending.status).toBe('PENDING')
      expect(stillPending.confirmedAt).toBeNull()
    })

    it('duplicate then cancel: normal refund and duplicate both show correctly, vendor gets nothing from duplicate', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()
      mRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
      mCreateAuditLog.mockReset()

      // Confirm the booking with the first (applied) payment.
      const first = await settleBookingPayment(f.payment.reference, paystackResult())
      expect(first.action).toBe('PAID_AND_CONFIRMED')
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('CONFIRMED')

      // A second successful payment lands on the confirmed booking: it cannot
      // apply, so it is PAID + unapplied. Booking and slot are undisturbed.
      const secondPayment = await prisma.bookingPayment.create({
        data: {
          bookingId: f.booking.id,
          type: 'DEPOSIT',
          amount: new Prisma.Decimal('100.00'),
          currency: 'GHS',
          status: 'PENDING',
          reference: `PAY-SP-DUP-${Date.now()}`,
          paystackRef: `PS-SP-DUP-${Date.now()}`,
        },
      })
      const dupResult = await settleBookingPayment(secondPayment.reference, paystackResult())
      expect(dupResult.action).toBe('PAID_UNAPPLIED')
      const dup = (await prisma.bookingPayment.findUnique({ where: { id: secondPayment.id } }))!
      expect(dup.status).toBe('PAID')
      expect(dup.unapplied).toBe(true)

      const stillConfirmed = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(stillConfirmed.status).toBe('CONFIRMED')
      const untouchedSlot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(untouchedSlot.bookedCount).toBe(1)

      // Mark the duplicate (unapplied) payment refunded by paymentId: credits
      // only that payment, never changes the booking status.
      const dupRequest = new NextRequest('http://localhost/api/admin/bookings/x/refund/mark', {
        method: 'POST',
        body: JSON.stringify({
          amount: 100,
          paymentId: dup.id,
          confirm: true,
          note: 'duplicate charge refund',
        }),
      })
      const dupRes = await markRefundedRoute(dupRequest, { params: { id: f.booking.id } })
      expect(dupRes.status).toBe(200)
      const dupBody = await dupRes.json()
      expect(dupBody.message).toBe('Payment marked refunded')
      expect(dupBody.totalRefundedGhs).toBe(100)
      expect(dupBody.bookingStatus).toBe('CONFIRMED')

      const updatedDup = (await prisma.bookingPayment.findUnique({ where: { id: secondPayment.id } }))!
      expect(Number(updatedDup.refundedAmount.toNumber())).toBe(100)
      const updatedBooking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(updatedBooking.status).toBe('CONFIRMED')
      expect(updatedBooking.refundedAt).toBeNull()
      expect(mCreateAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'PAYMENT_MARKED_REFUNDED', entityId: f.booking.id })
      )

      // Cancel the booking: the duplicate unapplied payment does not block
      // cancellation, and marking it refunded did not touch the booking status.
      await prisma.booking.update({
        where: { id: f.booking.id },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      })
      const cancelledBooking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(cancelledBooking.status).toBe('CANCELLED')

      // Payout same as before the duplicate: only the original (applied)
      // payment counts; the duplicate PAID payment and its refund are ignored.
      await prisma.booking.update({
        where: { id: f.booking.id },
        data: { status: 'COMPLETED', completedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) },
      })
      const payouts = await getPayoutEligibleBookings(f.vendorUser.id)
      const payoutBooking = payouts.find((b) => b.id === f!.booking.id)
      expect(payoutBooking).toBeDefined()
      expect(payoutBooking!.onlinePaidPesewas).toBe(10000)
      // Default commission is 1%: 10000 - 100 fee = 9900. The duplicate
      // payment and its refund are not counted.
      expect(payoutBooking!.payoutPesewas).toBe(9900)

      await prisma.bookingPayment.delete({ where: { id: secondPayment.id } })
    })
  })

  describeIntegration('concurrency', () => {
    let f: { vendorUser: { id: string }; adminUser: { id: string }; customerUser: { id: string }; store: { id: string }; service: { id: string }; category: { id: string }; slot: { id: string }; booking: { id: string; startAt: Date; endAt: Date }; payment: { id: string; reference: string }; otherCustomer?: { id: string }; otherBooking?: { id: string } } | null = null

    afterEach(async () => {
      const current = f
      f = null
      if (current) {
        await cleanup({
          vendorUser: current.vendorUser.id,
          adminUser: current.adminUser.id,
          customerUser: current.customerUser.id,
          booking: current.booking.id,
          payment: current.payment.id,
          slot: current.slot.id,
          service: current.service.id,
          store: current.store.id,
          category: current.category.id,
          otherCustomer: current.otherCustomer?.id ?? undefined,
          otherBooking: current.otherBooking?.id ?? undefined,
        })
      }
      vi.clearAllMocks()
    })

    it('two calls at once settle the payment exactly once', async () => {
      if (!isIntegrationEnabled) return
      f = await createFixtures()

      const [first, second] = await Promise.allSettled([
        settleBookingPayment(f.payment.reference, paystackResult()),
        settleBookingPayment(f.payment.reference, paystackResult()),
      ])

      const values: { action?: string; error?: string }[] = [first, second].map((r) =>
        r.status === 'fulfilled' ? { action: r.value.action } : { error: String(r.reason) }
      )
      const actions = values.map((v) => v.action ?? '')
      expect(actions).toEqual(expect.arrayContaining(['PAID_AND_CONFIRMED', 'NO_OP']))
      expect(values.some((v) => v.error)).toBe(false)

      const payment = (await prisma.bookingPayment.findUnique({ where: { id: f.payment.id } }))!
      expect(payment.status).toBe('PAID')
      const booking = (await prisma.booking.findUnique({ where: { id: f.booking.id } }))!
      expect(booking.status).toBe('CONFIRMED')
      const slot = (await prisma.bookingSlot.findUnique({ where: { id: f.slot.id } }))!
      expect(slot.bookedCount).toBe(1)
      expect(mConfirmed).toHaveBeenCalledTimes(1)
    })
  })
})
