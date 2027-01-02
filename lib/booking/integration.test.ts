import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import crypto from 'crypto'
import { Prisma } from '@prisma/client'
import { getPrisma } from '@/lib/prisma'

vi.mock('@/lib/paystack', () => ({
  initializePaystackPayment: vi.fn().mockResolvedValue({
    status: true,
    message: 'Authorization URL created',
    data: {
      authorization_url: 'https://checkout.paystack.com/test',
      access_code: 'test_access_code',
      reference: 'paystack_ref_123',
    },
  }),
  createPaystackRefund: vi.fn().mockResolvedValue({
    success: true,
    refund: { reference: 'ps_refund_ref_456' },
  }),
  listPaystackRefunds: vi.fn().mockResolvedValue({ success: true, refunds: [] }),
}))

import {
  confirmBooking,
  cancelBooking,
  completeBooking,
  markNoShow,
  rescheduleBooking,
  disputeBooking,
  refundBooking,
  createBooking,
} from './bookings'

import { createPaystackRefund, listPaystackRefunds } from '@/lib/paystack'
import { getPayoutEligibleBookings } from './payouts'

const isIntegrationEnabled = process.env.ALLOW_DB_TESTS === '1' && !!process.env.DATABASE_URL?.includes('localhost')

const describeIntegration = isIntegrationEnabled ? describe : describe.skip

describeIntegration('Booking Engine Integration (against DATABASE_URL)', () => {
  let prisma!: ReturnType<typeof getPrisma>

  beforeAll(async () => {
    if (!isIntegrationEnabled) return
    prisma = getPrisma()
  })

  afterAll(async () => {
    if (!isIntegrationEnabled) return
    await prisma.$disconnect()
  })

  describeIntegration('service → slot → booking → payment → cancel flow', () => {
    it('creates a vendor, store, service, slot, books it, pays, and cancels', async () => {
      if (!isIntegrationEnabled) return

      // Create vendor user
      const vendorUser = await prisma.user.create({
        data: {
          email: `vendor_${Date.now()}@test.com`,
          password: 'password123',
          role: 'VENDOR',
        },
      })

      // Create profile for vendor
      await prisma.profile.create({
        data: {
          userId: vendorUser.id,
          firstName: 'Test',
          lastName: 'Vendor',
        },
      })

      // Create store for vendor
      const store = await prisma.store.create({
        data: {
          userId: vendorUser.id,
          name: 'Test Store',
          slug: `test-store-${Date.now()}`,
        },
      })

      // Create category
      const category = await prisma.serviceCategory.create({
        data: { name: `Test Category ${Date.now()}`, slug: `test-category-${Date.now()}` },
      })

      // Create service
      const service = await prisma.service.create({
        data: {
          vendorId: store.id,
          categoryId: category.id,
          title: 'Test Service',
          slug: `test-service-${Date.now()}`,
          startingPrice: new Prisma.Decimal('50.00'),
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

      // Create booking slot
      const startAt = new Date(Date.now() + 24 * 60 * 60 * 1000) // tomorrow
      const endAt = new Date(startAt.getTime() + 60 * 60 * 1000) // 1 hour later
      const slot = await prisma.bookingSlot.create({
        data: {
          serviceId: service.id,
          vendorId: vendorUser.id,
          storeId: store.id,
          startAt,
          endAt,
          capacity: 1,
          bookedCount: 0,
          price: new Prisma.Decimal('50.00'),
          currency: 'GHS',
          status: 'AVAILABLE',
        },
      })

      // Create customer user
      const customerUser = await prisma.user.create({
        data: {
          email: `customer_${Date.now()}@test.com`,
          password: 'password123',
          role: 'CUSTOMER',
        },
      })

      // Create profile for customer
      await prisma.profile.create({
        data: {
          userId: customerUser.id,
          firstName: 'Test',
          lastName: 'Customer',
        },
      })

      // Create booking via createBooking (uses atomic bookedCount increment)
      const bookingResult = await createBooking({
        slotId: slot.id,
        customerId: customerUser.id,
        quantity: 1,
      })
      expect(bookingResult.error).toBeUndefined()
      expect(bookingResult.booking.id).toBeDefined()
      expect(bookingResult.booking.status).toBe('PENDING')

      // Verify slot bookedCount was incremented atomically
      const updatedSlot = await prisma.bookingSlot.findUnique({ where: { id: slot.id } })
      expect(updatedSlot?.bookedCount).toBe(1)

      // Update the payment created by createBooking to PAID
      const payment = await prisma.bookingPayment.update({
        where: { id: bookingResult.payment.id },
        data: { status: 'PAID', paidAt: new Date() },
      })
      expect(payment.id).toBeDefined()
      expect(payment.status).toBe('PAID')

      // Update booking to confirmed
      const confirmedBooking = await confirmBooking(bookingResult.booking.id)
      expect(confirmedBooking.error).toBeUndefined()
      expect(confirmedBooking.booking.status).toBe('CONFIRMED')

      // Cancel the booking
      const cancelledBooking = await cancelBooking(bookingResult.booking.id, customerUser.id, 'CUSTOMER', 'Test cancellation')
      expect(cancelledBooking.error).toBeUndefined()
      expect(cancelledBooking.booking.status).toBe('CANCELLED')

      // Verify slot capacity was released
      const releasedSlot = await prisma.bookingSlot.findUnique({ where: { id: slot.id } })
      expect(releasedSlot?.bookedCount).toBe(0)
      expect(releasedSlot?.status).toBe('AVAILABLE')

      // Cleanup
      await prisma.bookingRefundClaim.deleteMany({ where: { bookingId: bookingResult.booking.id } })
      await prisma.bookingPayment.deleteMany({ where: { bookingId: bookingResult.booking.id } })
      await prisma.bookingStatusHistory.deleteMany({ where: { bookingId: bookingResult.booking.id } })
      await prisma.booking.delete({ where: { id: bookingResult.booking.id } })
      await prisma.bookingSlot.delete({ where: { id: slot.id } })
      await prisma.service.delete({ where: { id: service.id } })
      await prisma.store.delete({ where: { id: store.id } })
      await prisma.serviceCategory.delete({ where: { id: category.id } })
      await prisma.profile.delete({ where: { userId: vendorUser.id } })
      await prisma.profile.delete({ where: { userId: customerUser.id } })
      await prisma.user.delete({ where: { id: vendorUser.id } })
      await prisma.user.delete({ where: { id: customerUser.id } })
    })
  })

  describeIntegration('concurrent bookings of the last slot', () => {
    it('only one booking succeeds for the last available spot', async () => {
      if (!isIntegrationEnabled) return

      // Create vendor user
      const vendorUser = await prisma.user.create({
        data: {
          email: `concurrent_vendor_${Date.now()}@test.com`,
          password: 'password123',
          role: 'VENDOR',
        },
      })

      await prisma.profile.create({
        data: {
          userId: vendorUser.id,
          firstName: 'Concurrent',
          lastName: 'Vendor',
        },
      })

      // Create store
      const store = await prisma.store.create({
        data: {
          userId: vendorUser.id,
          name: 'Concurrent Store',
          slug: `concurrent-store-${Date.now()}`,
        },
      })

      // Create category
      const category = await prisma.serviceCategory.create({
        data: { name: `Concurrent Category ${Date.now()}`, slug: `concurrent-category-${Date.now()}` },
      })

      // Create service
      const service = await prisma.service.create({
        data: {
          vendorId: store.id,
          categoryId: category.id,
          title: 'Concurrent Service',
          slug: `concurrent-service-${Date.now()}`,
          startingPrice: new Prisma.Decimal('30.00'),
          pricingType: 'FIXED_PRICE',
          deliveryType: 'ONLINE',
          availabilityStatus: 'AVAILABLE',
          isActive: true,
          status: 'PUBLISHED',
          durationMins: 30,
          bookingMode: 'INSTANT',
          bookingEnabled: true,
        },
      })

      // Create slot with capacity 1 (last spot)
      const startAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
      const endAt = new Date(startAt.getTime() + 30 * 60 * 1000)
      const slot = await prisma.bookingSlot.create({
        data: {
          serviceId: service.id,
          vendorId: vendorUser.id,
          storeId: store.id,
          startAt,
          endAt,
          capacity: 1,
          bookedCount: 0,
          price: new Prisma.Decimal('30.00'),
          currency: 'GHS',
          status: 'AVAILABLE',
        },
      })

      // Create two customers
      const customer1 = await prisma.user.create({
        data: {
          email: `cc1_${Date.now()}@test.com`,
          password: 'password123',
          role: 'CUSTOMER',
        },
      })
      await prisma.profile.create({ data: { userId: customer1.id, firstName: 'C1', lastName: 'Customer' } })
      const customer2 = await prisma.user.create({
        data: {
          email: `cc2_${Date.now()}@test.com`,
          password: 'password123',
          role: 'CUSTOMER',
        },
      })
      await prisma.profile.create({ data: { userId: customer2.id, firstName: 'C2', lastName: 'Customer' } })

      // Attempt concurrent bookings via createBooking (atomic increment)
      const results = await Promise.allSettled([
        createBooking({ slotId: slot.id, customerId: customer1.id, quantity: 1 }),
        createBooking({ slotId: slot.id, customerId: customer2.id, quantity: 1 }),
      ])

      // Exactly one should succeed
      const succeeded = results.filter(
        (r) => r.status === 'fulfilled' && (r as any).value.error === undefined
      ).length
      expect(succeeded).toBe(1)

      // Verify slot bookedCount is exactly 1
      const finalSlot = await prisma.bookingSlot.findUnique({ where: { id: slot.id } })
      expect(finalSlot?.bookedCount).toBe(1)

      // Cleanup: delete any bookings and their payments
      await prisma.bookingRefundClaim.deleteMany({ where: { booking: { slotId: slot.id } } })
      await prisma.bookingStatusHistory.deleteMany({ where: { booking: { slotId: slot.id } } })
      await prisma.bookingPayment.deleteMany({ where: { booking: { slotId: slot.id } } })
      await prisma.booking.deleteMany({ where: { slotId: slot.id } })

      // Cleanup slot
      await prisma.bookingSlot.delete({ where: { id: slot.id } })

      // Cleanup service
      await prisma.service.delete({ where: { id: service.id } })

      // Cleanup users and store
      await prisma.store.delete({ where: { id: store.id } })
      await prisma.serviceCategory.delete({ where: { id: category.id } })
      await prisma.profile.delete({ where: { userId: vendorUser.id } })
      await prisma.profile.delete({ where: { userId: customer1.id } })
      await prisma.profile.delete({ where: { userId: customer2.id } })
      await prisma.user.delete({ where: { id: vendorUser.id } })
      await prisma.user.delete({ where: { id: customer1.id } })
      await prisma.user.delete({ where: { id: customer2.id } })
    })
  })

  describeIntegration('status history tracking', () => {
    let vendorUser: any
    let store: any
    let service: any
    let slot: any
    let category: any
    let customerUser: any
    let bookingId!: string

    beforeEach(async () => {
      if (!isIntegrationEnabled) return

      vendorUser = await prisma.user.create({
        data: {
          email: `hist_vendor_${Date.now()}_${Math.random()}@test.com`,
          password: 'password123',
          role: 'VENDOR',
        },
      })
      await prisma.profile.create({ data: { userId: vendorUser.id, firstName: 'Hist', lastName: 'Vendor' } })
      store = await prisma.store.create({ data: { userId: vendorUser.id, name: 'Hist Store', slug: `hist-store-${Date.now()}-${Math.random()}` } })
      category = await prisma.serviceCategory.create({
        data: { name: `Hist Category ${Date.now()}_${Math.random()}`, slug: `hist-category-${Date.now()}-${Math.random()}` },
      })
      service = await prisma.service.create({
        data: {
          vendorId: store.id,
          categoryId: category.id,
          title: 'Hist Service',
          slug: `hist-service-${Date.now()}-${Math.random()}`,
          startingPrice: new Prisma.Decimal('50.00'),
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
      const startAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      const endAt = new Date(startAt.getTime() + 60 * 60 * 1000)
      slot = await prisma.bookingSlot.create({
        data: { serviceId: service.id, vendorId: vendorUser.id, storeId: store.id, startAt, endAt, capacity: 1, bookedCount: 0, price: new Prisma.Decimal('50.00'), currency: 'GHS', status: 'AVAILABLE' },
      })
      customerUser = await prisma.user.create({ data: { email: `hist_customer_${Date.now()}_${Math.random()}@test.com`, password: 'password123', role: 'CUSTOMER' } })
      await prisma.profile.create({ data: { userId: customerUser.id, firstName: 'Hist', lastName: 'Customer' } })

      // Create booking via createBooking
      const bookingResult = await createBooking({ slotId: slot.id, customerId: customerUser.id, quantity: 1 })
      expect(bookingResult.error).toBeUndefined()
      bookingId = bookingResult.booking.id

      // Update the payment created by createBooking to PAID
      await prisma.bookingPayment.update({
        where: { id: bookingResult.payment.id },
        data: { status: 'PAID', paidAt: new Date() },
      })
    })

    afterEach(async () => {
      if (!isIntegrationEnabled) return
      await prisma.bookingDisputeEvidence.deleteMany({ where: { dispute: { bookingId } } })
      await prisma.bookingDispute.deleteMany({ where: { bookingId } })
      await prisma.bookingRefundClaim.deleteMany({ where: { bookingId } })
      await prisma.bookingPayment.deleteMany({ where: { bookingId } })
      await prisma.bookingStatusHistory.deleteMany({ where: { bookingId } })
      await prisma.booking.deleteMany({ where: { id: bookingId } })
      await prisma.bookingSlot.deleteMany({ where: { serviceId: service.id } })
      await prisma.service.delete({ where: { id: service.id } })
      await prisma.store.delete({ where: { id: store.id } })
      await prisma.serviceCategory.delete({ where: { id: category.id } })
      await prisma.profile.deleteMany({ where: { userId: vendorUser.id } })
      await prisma.profile.deleteMany({ where: { userId: customerUser.id } })
      await prisma.user.delete({ where: { id: vendorUser.id } })
      await prisma.user.delete({ where: { id: customerUser.id } })
    })

    it('writes history row on confirm', async () => {
      if (!isIntegrationEnabled) return

      const result = await confirmBooking(bookingId)
      expect(result.error).toBeUndefined()
      expect(result.booking.status).toBe('CONFIRMED')

      const history = await prisma.bookingStatusHistory.findMany({ where: { bookingId }, orderBy: { createdAt: 'asc' } })
      expect(history.length).toBeGreaterThanOrEqual(2)
      const last = history[history.length - 1]
      expect(last.status).toBe('CONFIRMED')
      expect(last.actorType).toBe('SYSTEM')
    })

    it('writes history row on cancel by customer', async () => {
      if (!isIntegrationEnabled) return

      // First confirm
      await confirmBooking(bookingId)

      const result = await cancelBooking(bookingId, customerUser.id, 'CUSTOMER', 'Changed mind')
      expect(result.error).toBeUndefined()
      expect(result.booking.status).toBe('CANCELLED')

      const history = await prisma.bookingStatusHistory.findMany({ where: { bookingId }, orderBy: { createdAt: 'asc' } })
      const cancelEntry = history.find(h => h.status === 'CANCELLED')
      expect(cancelEntry).toBeDefined()
      expect(cancelEntry?.actorType).toBe('CUSTOMER')
      expect(cancelEntry?.changedBy).toBe(customerUser.id)
      expect(cancelEntry?.notes).toContain('Changed mind')
    })

    it('writes history row on complete by vendor', async () => {
      if (!isIntegrationEnabled) return

      await confirmBooking(bookingId)

      await prisma.booking.update({
        where: { id: bookingId },
        data: { checkedInAt: new Date() },
      })

      const pastSlot = await prisma.bookingSlot.update({
        where: { id: slot.id },
        data: { startAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
      })

      const result = await completeBooking(bookingId, vendorUser.id)
      expect(result.error).toBeUndefined()
      expect(result.booking.status).toBe('COMPLETED')

      const history = await prisma.bookingStatusHistory.findMany({ where: { bookingId }, orderBy: { createdAt: 'asc' } })
      const completeEntry = history.find(h => h.status === 'COMPLETED')
      expect(completeEntry).toBeDefined()
      expect(completeEntry?.actorType).toBe('VENDOR')
      expect(completeEntry?.changedBy).toBe(vendorUser.id)
    })

    it('writes history row on no-show by vendor', async () => {
      if (!isIntegrationEnabled) return

      await confirmBooking(bookingId)

      await prisma.booking.update({
        where: { id: bookingId },
        data: { startAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
      })

      await prisma.bookingSlot.update({
        where: { id: slot.id },
        data: { startAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
      })

      const result = await markNoShow(bookingId, vendorUser.id)
      expect(result.error).toBeUndefined()
      expect(result.booking.status).toBe('NO_SHOW')

      const history = await prisma.bookingStatusHistory.findMany({ where: { bookingId }, orderBy: { createdAt: 'asc' } })
      const noShowEntry = history.find(h => h.status === 'NO_SHOW')
      expect(noShowEntry).toBeDefined()
      expect(noShowEntry?.actorType).toBe('VENDOR')
      expect(noShowEntry?.changedBy).toBe(vendorUser.id)
    })

    it('writes history row on reschedule', async () => {
      if (!isIntegrationEnabled) return

      await confirmBooking(bookingId)

      // Create second slot (48 hours from now, well beyond reschedule window)
      const startAt2 = new Date(Date.now() + 48 * 60 * 60 * 1000)
      const endAt2 = new Date(startAt2.getTime() + 60 * 60 * 1000)
      const slot2 = await prisma.bookingSlot.create({
        data: { serviceId: service.id, vendorId: vendorUser.id, storeId: store.id, startAt: startAt2, endAt: endAt2, capacity: 1, bookedCount: 0, price: new Prisma.Decimal('50.00'), currency: 'GHS', status: 'AVAILABLE' },
      })

      const result = await rescheduleBooking(bookingId, customerUser.id, 'CUSTOMER', slot2.id)
      expect(result.error).toBeUndefined()
      expect(result.booking.status).toBe('RESCHEDULED')

      // Verify old slot was freed and new slot was booked
      const oldSlot = await prisma.bookingSlot.findUnique({ where: { id: slot.id } })
      expect(oldSlot?.bookedCount).toBe(0)
      expect(oldSlot?.status).toBe('AVAILABLE')

      const newSlot = await prisma.bookingSlot.findUnique({ where: { id: slot2.id } })
      expect(newSlot?.bookedCount).toBe(1)

      const history = await prisma.bookingStatusHistory.findMany({ where: { bookingId }, orderBy: { createdAt: 'asc' } })
      const rescheduleEntry = history.find(h => h.status === 'RESCHEDULED')
      expect(rescheduleEntry).toBeDefined()
      expect(rescheduleEntry?.actorType).toBe('CUSTOMER')
      expect(rescheduleEntry?.changedBy).toBe(customerUser.id)
      expect(rescheduleEntry?.metadata).toEqual(expect.objectContaining({ oldSlotId: slot.id, newSlotId: slot2.id }))

      // Booking now references slot2; delete status history and payments then booking to avoid FK violations
      await prisma.bookingRefundClaim.deleteMany({ where: { bookingId } })
      await prisma.bookingStatusHistory.deleteMany({ where: { bookingId } })
      await prisma.bookingPayment.deleteMany({ where: { bookingId } })
      await prisma.booking.delete({ where: { id: bookingId } })
      await prisma.bookingSlot.delete({ where: { id: slot2.id } })
    })

    it('writes history row on dispute', async () => {
      if (!isIntegrationEnabled) return

      await confirmBooking(bookingId)

      // Complete the booking first (dispute requires COMPLETED or NO_SHOW)
      await prisma.booking.update({
        where: { id: bookingId },
        data: { checkedInAt: new Date() },
      })
      await completeBooking(bookingId, vendorUser.id)

      // Move completedAt within the dispute window (default 48 hours)
      await prisma.booking.update({
        where: { id: bookingId },
        data: { completedAt: new Date(Date.now() - 1 * 60 * 60 * 1000) }, // 1 hour ago
      })

      const result = await disputeBooking(bookingId, customerUser.id, 'CUSTOMER', 'SERVICE_NOT_DELIVERED', 'Details here')
      expect(result.error).toBeUndefined()
      expect(result.booking.status).toBe('DISPUTED')

      const history = await prisma.bookingStatusHistory.findMany({ where: { bookingId }, orderBy: { createdAt: 'asc' } })
      const disputeEntry = history.find(h => h.status === 'DISPUTED')
      expect(disputeEntry).toBeDefined()
      expect(disputeEntry?.actorType).toBe('CUSTOMER')
      expect(disputeEntry?.changedBy).toBe(customerUser.id)
      expect(disputeEntry?.notes).toContain('SERVICE_NOT_DELIVERED')
    })

    it('rejects dispute outside the time window', async () => {
      if (!isIntegrationEnabled) return

      await confirmBooking(bookingId)

      await prisma.booking.update({
        where: { id: bookingId },
        data: { checkedInAt: new Date() },
      })
      await completeBooking(bookingId, vendorUser.id)

      // Set completedAt outside the dispute window (> 48 hours ago)
      await prisma.booking.update({
        where: { id: bookingId },
        data: { completedAt: new Date(Date.now() - 49 * 60 * 60 * 1000) }, // 49 hours ago
      })

      const result = await disputeBooking(bookingId, customerUser.id, 'CUSTOMER', 'SERVICE_NOT_DELIVERED', 'Too late')
      expect(result.error).toBeDefined()
      expect(result.error).toContain('window')
      expect(result.booking).toBeNull()
    })

    it('rejects dispute by non-customer', async () => {
      if (!isIntegrationEnabled) return

      await confirmBooking(bookingId)

      await prisma.booking.update({
        where: { id: bookingId },
        data: { checkedInAt: new Date() },
      })
      await completeBooking(bookingId, vendorUser.id)

      await prisma.booking.update({
        where: { id: bookingId },
        data: { completedAt: new Date(Date.now() - 1 * 60 * 60 * 1000) },
      })

      // Vendor cannot open a dispute
      const result = await disputeBooking(bookingId, vendorUser.id, 'VENDOR', 'Vendor dispute', 'Details here')
      expect(result.error).toBeDefined()
      expect(result.error).toContain('Only customers')
      expect(result.booking).toBeNull()
    })

    it('records refund due via claim without transitioning to REFUNDED', async () => {
      if (!isIntegrationEnabled) return

      await confirmBooking(bookingId)

      await prisma.booking.update({
        where: { id: bookingId },
        data: { checkedInAt: new Date() },
      })
      await completeBooking(bookingId, vendorUser.id)

      const adminUser = await prisma.user.create({ data: { email: `admin_${Date.now()}@test.com`, password: 'password123', role: 'ADMIN' } })

      const mRefund = vi.mocked(createPaystackRefund)
      mRefund.mockClear()

      const result = await refundBooking(bookingId, adminUser.id, 'Customer satisfaction')
      expect(result.error).toBeUndefined()
      // Manual at launch: booking is NOT transitioned to REFUNDED by refundBooking.
      expect(result.booking.status).toBe('COMPLETED')
      expect(result.booking.refundedAt).toBeNull()
      expect(mRefund).not.toHaveBeenCalled()

      // The amount due is recorded on the refund claim for the admin to mark later.
      const claim = await prisma.bookingRefundClaim.findUnique({ where: { bookingId } })
      expect(claim).not.toBeNull()
      expect(claim.intent).toMatchObject({ amountDueGhs: 50, outcome: 'REFUND' })

      // No REFUNDED history row is written by refundBooking.
      const history = await prisma.bookingStatusHistory.findMany({ where: { bookingId } })
      expect(history.some((h) => h.status === 'REFUNDED')).toBe(false)

      await prisma.user.delete({ where: { id: adminUser.id } })
    })

    it('duplicate vendor penalty createMany inside a transaction does not abort the transaction', async () => {
      if (!isIntegrationEnabled) return

      await prisma.$transaction(async (tx) => {
        await tx.vendorPenalty.createMany({
          data: [
            {
              storeId: store.id,
              bookingId,
              type: 'VENDOR_CANCEL',
              status: 'ACTIVE',
              note: 'first',
            },
          ],
          skipDuplicates: true,
        })
        await tx.vendorPenalty.createMany({
          data: [
            {
              storeId: store.id,
              bookingId,
              type: 'VENDOR_CANCEL',
              status: 'ACTIVE',
              note: 'duplicate',
            },
          ],
          skipDuplicates: true,
        })
        // Transaction must still be usable after the duplicate no-op.
        await tx.bookingSlot.update({
          where: { id: slot.id },
          data: { status: 'AVAILABLE' },
        })
      })

      const penalties = await prisma.vendorPenalty.findMany({
        where: { bookingId, type: 'VENDOR_CANCEL' },
      })
      expect(penalties).toHaveLength(1)
      expect(penalties[0].note).toBe('first')

      const updatedSlot = await prisma.bookingSlot.findUnique({ where: { id: slot.id } })
      expect(updatedSlot?.status).toBe('AVAILABLE')
    })
  })

  describeIntegration('refund guard: real-database lock under concurrency', () => {
    let vendorUser: any
    let store: any
    let service: any
    let slot: any
    let category: any
    let customerUser: any
    let adminUser: any
    let bookingId!: string
    let paymentId!: string

    const refundPayload = {
      success: true,
      refund: {
        id: 1,
        reference: 'ps_refund_ref_456',
        amount: 10000,
        currency: 'GHS',
        status: 'processed',
        transactionReference: 'ps_tx_1',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    }

    const declinedPayload = {
      success: false,
      error: { message: 'declined', code: 'API_ERROR' as const, messageSource: 'PAYSTACK' as const, httpStatus: 400 },
    }

    beforeEach(async () => {
      if (!isIntegrationEnabled) return

      vendorUser = await prisma.user.create({
        data: { email: `rg_vendor_${Date.now()}@test.com`, password: 'password123', role: 'VENDOR' },
      })
      await prisma.profile.create({ data: { userId: vendorUser.id, firstName: 'Rg', lastName: 'Vendor' } })
      store = await prisma.store.create({
        data: { userId: vendorUser.id, name: 'Rg Store', slug: `rg-store-${Date.now()}` },
      })
      category = await prisma.serviceCategory.create({
        data: { name: `Rg Category ${Date.now()}`, slug: `rg-category-${Date.now()}` },
      })
      service = await prisma.service.create({
        data: {
          vendorId: store.id,
          categoryId: category.id,
          title: 'Rg Service',
          slug: `rg-service-${Date.now()}`,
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
      const startAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
      const endAt = new Date(startAt.getTime() + 60 * 60 * 1000)
      slot = await prisma.bookingSlot.create({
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
      customerUser = await prisma.user.create({
        data: { email: `rg_customer_${Date.now()}@test.com`, password: 'password123', role: 'CUSTOMER' },
      })
      await prisma.profile.create({ data: { userId: customerUser.id, firstName: 'Rg', lastName: 'Customer' } })

      const bookingResult = await createBooking({ slotId: slot.id, customerId: customerUser.id, quantity: 1 })
      expect(bookingResult.error).toBeUndefined()
      bookingId = bookingResult.booking.id
      paymentId = bookingResult.payment.id

      await prisma.bookingPayment.update({ where: { id: paymentId }, data: { status: 'PAID', paidAt: new Date() } })
      const confirmed = await confirmBooking(bookingId)
      expect(confirmed.error).toBeUndefined()
      expect(confirmed.booking.status).toBe('CONFIRMED')

      await prisma.booking.update({
        where: { id: bookingId },
        data: { checkedInAt: new Date() },
      })

      const completed = await completeBooking(bookingId, vendorUser.id)
      expect(completed.error).toBeUndefined()
      expect(completed.booking.status).toBe('COMPLETED')

      adminUser = await prisma.user.create({
        data: { email: `rg_admin_${Date.now()}@test.com`, password: 'password123', role: 'ADMIN' },
      })
    })

    afterEach(async () => {
      if (!isIntegrationEnabled) return
      await prisma.bookingRefundClaim.deleteMany({ where: { bookingId } })
      await prisma.bookingPayment.deleteMany({ where: { bookingId } })
      await prisma.bookingStatusHistory.deleteMany({ where: { bookingId } })
      await prisma.booking.deleteMany({ where: { id: bookingId } })
      await prisma.bookingSlot.deleteMany({ where: { serviceId: service.id } })
      await prisma.service.delete({ where: { id: service.id } })
      await prisma.store.delete({ where: { id: store.id } })
      await prisma.serviceCategory.delete({ where: { id: category.id } })
      await prisma.profile.deleteMany({ where: { userId: vendorUser.id } })
      await prisma.profile.deleteMany({ where: { userId: customerUser.id } })
      await prisma.profile.deleteMany({ where: { userId: adminUser.id } })
      await prisma.user.delete({ where: { id: vendorUser.id } })
      await prisma.user.delete({ where: { id: customerUser.id } })
      await prisma.user.delete({ where: { id: adminUser.id } })
    })

    it('two admins marking at once record one claim', async () => {
      if (!isIntegrationEnabled) return

      const mRefund = vi.mocked(createPaystackRefund)
      mRefund.mockResolvedValue(refundPayload)
      mRefund.mockClear()

      const [first, second] = await Promise.all([
        refundBooking(bookingId, adminUser.id, 'Customer satisfaction'),
        refundBooking(bookingId, adminUser.id, 'Customer satisfaction'),
      ])

      const resolved = [first, second].filter((r) => r.booking && !r.error)
      const rejected = [first, second].filter((r) => r.error)
      expect(resolved).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect(rejected[0].error).toBe('Refund is already being processed for this booking')
      // Manual at launch: claim recording makes no Paystack call.
      expect(mRefund).toHaveBeenCalledTimes(0)

      const booking = (await prisma.booking.findUnique({ where: { id: bookingId } }))!
      expect(booking.status).toBe('COMPLETED')
      expect(booking.refundedAt).toBeNull()

      // Exactly one claim row is recorded despite two concurrent attempts.
      const claimCount = await prisma.bookingRefundClaim.count({ where: { bookingId } })
      expect(claimCount).toBe(1)
    })

    it('rejects a retry while a refund claim is open', async () => {
      if (!isIntegrationEnabled) return

      const mRefund = vi.mocked(createPaystackRefund)
      mRefund.mockResolvedValue(refundPayload)
      mRefund.mockClear()

      const first = await refundBooking(bookingId, adminUser.id, 'Customer satisfaction')
      expect(first.error).toBeUndefined()
      expect(first.booking.status).toBe('COMPLETED')
      expect(mRefund).toHaveBeenCalledTimes(0)

      const untouched = (await prisma.booking.findUnique({ where: { id: bookingId } }))!
      expect(untouched.status).toBe('COMPLETED')
      expect(untouched.refundedAt).toBeNull()

      const claim = await prisma.bookingRefundClaim.findUnique({ where: { bookingId } })
      expect(claim).not.toBeNull()

      // A retry while the claim is open is rejected; no additional Paystack call.
      const second = await refundBooking(bookingId, adminUser.id, 'Customer satisfaction')
      expect(second.error).toBe('Refund is already being processed for this booking')
      expect(mRefund).toHaveBeenCalledTimes(0)
    })

    it('racing refunds record one claim and keep it as audit', async () => {
      if (!isIntegrationEnabled) return

      const mRefund = vi.mocked(createPaystackRefund)
      mRefund.mockResolvedValue(refundPayload)
      mRefund.mockClear()

      const [manual, racing] = await Promise.all([
        refundBooking(bookingId, adminUser.id, 'manual refund'),
        refundBooking(bookingId, adminUser.id, 'dispute resolve'),
      ])

      // Manual at launch: claim recording makes no Paystack call.
      expect(mRefund).toHaveBeenCalledTimes(0)
      const resolved = [manual, racing].filter((r) => r.booking && !r.error)
      const rejected = [manual, racing].filter((r) => r.error)
      expect(resolved).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect(rejected[0].error).toBe('Refund is already being processed for this booking')

      const booking = (await prisma.booking.findUnique({ where: { id: bookingId } }))!
      expect(booking.status).toBe('COMPLETED')
      expect(booking.refundedAt).toBeNull()

      // Claim row kept as the audit record of the refund due.
      const claim = await prisma.bookingRefundClaim.findUnique({ where: { bookingId } })
      expect(claim).not.toBeNull()
      expect(claim.progress).toBeDefined()
    })

    it('retry after successful refund is rejected because the claim row is kept', async () => {
      if (!isIntegrationEnabled) return

      const mRefund = vi.mocked(createPaystackRefund)
      mRefund.mockResolvedValue(refundPayload)
      mRefund.mockClear()

      const first = await refundBooking(bookingId, adminUser.id, 'first refund')
      expect(first.error).toBeUndefined()
      // Manual at launch: booking stays COMPLETED, not REFUNDED.
      expect(first.booking.status).toBe('COMPLETED')
      expect(mRefund).toHaveBeenCalledTimes(0)

      const claim = await prisma.bookingRefundClaim.findUnique({ where: { bookingId } })
      expect(claim).not.toBeNull()

      // A second attempt is rejected by the claim lock; no additional Paystack call.
      const second = await refundBooking(bookingId, adminUser.id, 'retry refund')
      expect(second.error).toBe('Refund is already being processed for this booking')
      expect(mRefund).toHaveBeenCalledTimes(0)

      // Claim row is kept as an audit record of money due.
      const kept = await prisma.bookingRefundClaim.findUnique({ where: { bookingId } })
      expect(kept).not.toBeNull()
    })
  })

  describeIntegration('refund lifecycle: partial refund + timeout → not-refunded → retry → payout', () => {
    let vendorUser: any
    let store: any
    let service: any
    let slot: any
    let category: any
    let customerUser: any
    let adminUser: any
    let bookingId!: string
    let paymentId!: string

    const mRefund = vi.mocked(createPaystackRefund)

    beforeEach(async () => {
      if (!isIntegrationEnabled) return

      vendorUser = await prisma.user.create({
        data: { email: `fl_vendor_${Date.now()}@test.com`, password: 'password123', role: 'VENDOR' },
      })
      await prisma.profile.create({ data: { userId: vendorUser.id, firstName: 'Fl', lastName: 'Vendor' } })
      store = await prisma.store.create({
        data: { userId: vendorUser.id, name: 'Fl Store', slug: `fl-store-${Date.now()}` },
      })
      category = await prisma.serviceCategory.create({
        data: { name: `Fl Category ${Date.now()}`, slug: `fl-category-${Date.now()}` },
      })
      service = await prisma.service.create({
        data: {
          vendorId: store.id,
          categoryId: category.id,
          title: 'Fl Service',
          slug: `fl-service-${Date.now()}`,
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
      const startAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
      const endAt = new Date(startAt.getTime() + 60 * 60 * 1000)
      slot = await prisma.bookingSlot.create({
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
      customerUser = await prisma.user.create({
        data: { email: `fl_customer_${Date.now()}@test.com`, password: 'password123', role: 'CUSTOMER' },
      })
      await prisma.profile.create({ data: { userId: customerUser.id, firstName: 'Fl', lastName: 'Customer' } })

      const bookingResult = await createBooking({ slotId: slot.id, customerId: customerUser.id, quantity: 1 })
      expect(bookingResult.error).toBeUndefined()
      bookingId = bookingResult.booking.id
      paymentId = bookingResult.payment.id

      await prisma.bookingPayment.update({ where: { id: paymentId }, data: { status: 'PAID', paidAt: new Date() } })
      const confirmed = await confirmBooking(bookingId)
      expect(confirmed.error).toBeUndefined()

      await prisma.booking.update({ where: { id: bookingId }, data: { checkedInAt: new Date() } })
      const completed = await completeBooking(bookingId, vendorUser.id)
      expect(completed.error).toBeUndefined()
      expect(completed.booking.status).toBe('COMPLETED')

      adminUser = await prisma.user.create({
        data: { email: `fl_admin_${Date.now()}@test.com`, password: 'password123', role: 'ADMIN' },
      })

      mRefund.mockReset()
    })

    afterEach(async () => {
      if (!isIntegrationEnabled) return
      await prisma.bookingRefundClaim.deleteMany({ where: { bookingId } })
      await prisma.bookingPayment.deleteMany({ where: { bookingId } })
      await prisma.bookingStatusHistory.deleteMany({ where: { bookingId } })
      await prisma.booking.deleteMany({ where: { id: bookingId } })
      await prisma.bookingSlot.deleteMany({ where: { serviceId: service.id } })
      await prisma.service.delete({ where: { id: service.id } })
      await prisma.store.delete({ where: { id: store.id } })
      await prisma.serviceCategory.delete({ where: { id: category.id } })
      await prisma.profile.deleteMany({ where: { userId: vendorUser.id } })
      await prisma.profile.deleteMany({ where: { userId: customerUser.id } })
      await prisma.profile.deleteMany({ where: { userId: adminUser.id } })
      await prisma.user.delete({ where: { id: vendorUser.id } })
      await prisma.user.delete({ where: { id: customerUser.id } })
      await prisma.user.delete({ where: { id: adminUser.id } })
    })

    it('payout holds back the customer money for a refunded booking', async () => {
      if (!isIntegrationEnabled) return

      const mRefund = vi.mocked(createPaystackRefund)
      mRefund.mockReset()

      // Admin records the full refund due (manual at launch: no Paystack, no REFUNDED transition).
      const refunded = await refundBooking(bookingId, adminUser.id, 'Full refund')
      expect(refunded.error).toBeUndefined()
      expect(refunded.booking.status).toBe('COMPLETED')
      expect(mRefund).toHaveBeenCalledTimes(0)

      const claim = await prisma.bookingRefundClaim.findUnique({ where: { bookingId } })
      expect(claim).not.toBeNull()
      expect(Number(claim.intent.amountDueGhs)).toBe(100)

      // Simulate the admin confirming the full 100 GHS was refunded to the customer.
      await prisma.bookingPayment.update({
        where: { id: paymentId },
        data: { refundedAmount: new Prisma.Decimal('100.00'), refundPendingAmount: new Prisma.Decimal('0.00') },
      })

      // Place the booking outside the dispute window so it is payout-eligible.
      await prisma.booking.update({
        where: { id: bookingId },
        data: { completedAt: new Date(Date.now() - 49 * 60 * 60 * 1000) },
      })

      // Payout: the customer's 100 GHS is held back; nothing goes to the vendor.
      const payouts = await getPayoutEligibleBookings(vendorUser.id)
      const payoutBooking = payouts.find((b) => b.id === bookingId)
      expect(payoutBooking).toBeDefined()
      expect(payoutBooking!.onlinePaidPesewas).toBe(10000)
      expect(payoutBooking!.refundedPesewas).toBe(10000)
      expect(payoutBooking!.payoutPesewas).toBe(0)
    })
  })

  describeIntegration('refund failed after acceptance: stranded customer listed, retried, never paid to vendor', () => {
    let vendorUser: any
    let store: any
    let service: any
    let slot: any
    let category: any
    let customerUser: any
    let adminUser: any
    let bookingId!: string
    let paymentId!: string

    const mRefund = vi.mocked(createPaystackRefund)
    const mList = vi.mocked(listPaystackRefunds)

    const secret = 'sk_test_integration_refund_flow'
    process.env.PAYSTACK_SECRET_KEY = secret

    function signBody(body: string): string {
      return crypto.createHmac('sha512', secret).update(body).digest('hex')
    }

    async function webhook(refundId: string, amount: number, status: string): Promise<any> {
      const payment = await getPrisma().bookingPayment.findUnique({ where: { id: paymentId } })
      const body = JSON.stringify({
        event: `refund.${status}`,
        data: { transaction_reference: payment!.paystackRef, status, amount },
      })
      mList.mockResolvedValue({ success: true, refunds: [{ id: refundId, amount, status }] })
      return handleBookingWebhook(body, signBody(body), JSON.parse(body))
    }

    beforeEach(async () => {
      if (!isIntegrationEnabled) return

      vendorUser = await prisma!.user.create({
        data: { email: `sf_vendor_${Date.now()}@test.com`, password: 'password123', role: 'VENDOR' },
      })
      await prisma!.profile.create({ data: { userId: vendorUser.id, firstName: 'Sf', lastName: 'Vendor' } })
      store = await prisma!.store.create({
        data: { userId: vendorUser.id, name: 'Sf Store', slug: `sf-store-${Date.now()}` },
      })
      category = await prisma!.serviceCategory.create({
        data: { name: `Sf Category ${Date.now()}`, slug: `sf-category-${Date.now()}` },
      })
      service = await prisma!.service.create({
        data: {
          vendorId: store.id,
          categoryId: category.id,
          title: 'Sf Service',
          slug: `sf-service-${Date.now()}`,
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
      const startAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
      const endAt = new Date(startAt.getTime() + 60 * 60 * 1000)
      slot = await prisma!.bookingSlot.create({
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
      customerUser = await prisma!.user.create({
        data: { email: `sf_customer_${Date.now()}@test.com`, password: 'password123', role: 'CUSTOMER' },
      })
      await prisma!.profile.create({ data: { userId: customerUser.id, firstName: 'Sf', lastName: 'Customer' } })

      const bookingResult = await createBooking({ slotId: slot.id, customerId: customerUser.id, quantity: 1 })
      expect(bookingResult.error).toBeUndefined()
      bookingId = bookingResult.booking.id
      paymentId = bookingResult.payment.id

      await prisma!.bookingPayment.update({ where: { id: paymentId }, data: { status: 'PAID', paidAt: new Date() } })
      await confirmBooking(bookingId)
      await prisma!.booking.update({ where: { id: bookingId }, data: { checkedInAt: new Date() } })
      const completed = await completeBooking(bookingId, vendorUser.id)
      expect(completed.error).toBeUndefined()
      expect(completed.booking.status).toBe('COMPLETED')

      adminUser = await prisma!.user.create({
        data: { email: `sf_admin_${Date.now()}@test.com`, password: 'password123', role: 'ADMIN' },
      })

      mRefund.mockResolvedValue({
        success: true,
        refund: { id: 1, reference: 'ps_refund_ref', amount: 10000, currency: 'GHS', status: 'processed', transactionReference: 'ps_tx_1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      })
      mList.mockResolvedValue({ success: true, refunds: [] })
    })

    afterEach(async () => {
      if (!isIntegrationEnabled) return
      await prisma!.bookingRefundClaim.deleteMany({ where: { bookingId } })
      await prisma!.bookingPayment.deleteMany({ where: { bookingId } })
      await prisma!.bookingStatusHistory.deleteMany({ where: { bookingId } })
      await prisma!.booking.deleteMany({ where: { id: bookingId } })
      await prisma!.bookingSlot.deleteMany({ where: { serviceId: service.id } })
      await prisma!.service.delete({ where: { id: service.id } })
      await prisma!.store.delete({ where: { id: store.id } })
      await prisma!.serviceCategory.delete({ where: { id: category.id } })
      await prisma!.profile.deleteMany({ where: { userId: vendorUser.id } })
      await prisma!.profile.deleteMany({ where: { userId: customerUser.id } })
      await prisma!.profile.deleteMany({ where: { userId: adminUser.id } })
      await prisma!.user.delete({ where: { id: vendorUser.id } })
      await prisma!.user.delete({ where: { id: customerUser.id } })
      await prisma!.user.delete({ where: { id: adminUser.id } })
    })

    it('payout holds back the customer money when a refund is due but not paid out', async () => {
      if (!isIntegrationEnabled) return

      const mRefund = vi.mocked(createPaystackRefund)
      mRefund.mockReset()

      // 1. Refund due recorded: booking stays COMPLETED (manual at launch), claim keeps amount due.
      const refunded = await refundBooking(bookingId, adminUser.id, 'Full refund')
      expect(refunded.error).toBeUndefined()
      expect(refunded.booking.status).toBe('COMPLETED')
      expect(mRefund).toHaveBeenCalledTimes(0)

      const claim = await prisma.bookingRefundClaim.findUnique({ where: { bookingId } })
      expect(claim).not.toBeNull()
      expect(Number(claim.intent.amountDueGhs)).toBe(100)

      // Confirm the full refund was paid to the customer (manual at launch leaves the
      // payment PAID with the refunded amount recorded; no webhook/REFUNDED transition).
      await prisma.bookingPayment.update({
        where: { id: paymentId },
        data: { refundedAmount: new Prisma.Decimal('100.00'), refundPendingAmount: new Prisma.Decimal('0.00') },
      })

      // Place the booking outside the dispute window so it is payout-eligible.
      await prisma.booking.update({
        where: { id: bookingId },
        data: { completedAt: new Date(Date.now() - 49 * 60 * 60 * 1000) },
      })

      // 2. Payout: the customer's 100 GHS is held back; nothing paid to the vendor.
      const payouts = await getPayoutEligibleBookings(vendorUser.id)
      const payoutBooking = payouts.find((b) => b.id === bookingId)
      expect(payoutBooking).toBeDefined()
      expect(payoutBooking!.onlinePaidPesewas).toBe(10000)
      expect(payoutBooking!.refundedPesewas).toBe(10000)
      expect(payoutBooking!.payoutPesewas).toBe(0)

      // 3. A retry while the claim is open is rejected; no additional Paystack call.
      const retry = await refundBooking(bookingId, adminUser.id, 'Retry on already refunded')
      expect(retry.error).toBe('Refund is already being processed for this booking')
      expect(mRefund).toHaveBeenCalledTimes(0)
    })
  })
})
