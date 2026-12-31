import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { POST } from '@/app/api/cron/booking-tick/route'

const isIntegrationEnabled = process.env.ALLOW_DB_TESTS === '1' && !!process.env.DATABASE_URL?.includes('localhost')
const describeIntegration = isIntegrationEnabled ? describe : describe.skip

let prisma: ReturnType<typeof getPrisma> | null = null
let ids: {
  vendorUserId: string
  customerUserId: string
  storeId: string
  serviceCategoryId: string
  serviceId: string
  ruleId: string
  slotId: string
  bookingId: string
  reminderBookingId: string
} | null = null

const SECRET = 'correct-secret'
const NOW = new Date('2026-12-31T12:00:00Z')
const SLOT_END = new Date('2026-12-30T10:00:00Z') // 26h before NOW -> stuck nudge eligible
const SLOT_START = new Date('2026-12-30T09:00:00Z')
const REMINDER_START = new Date('2026-12-31T14:00:00Z') // 2h after NOW -> 24h reminder eligible

function buildRequest(authHeader: string | null, url = 'http://localhost/api/cron/booking-tick'): NextRequest {
  const headers = new Headers()
  if (authHeader) headers.set('authorization', authHeader)
  return new NextRequest(url, { headers })
}

describeIntegration('Booking Tick cron (against DATABASE_URL)', () => {
  beforeAll(async () => {
    if (!isIntegrationEnabled) return
    prisma = getPrisma()

    const vendorUser = await prisma!.user.create({
      data: { email: `tick-vendor-${Date.now()}@example.com`, password: 'x', role: 'VENDOR' },
    })
    const customerUser = await prisma!.user.create({
      data: { email: `tick-customer-${Date.now()}@example.com`, password: 'x', role: 'CUSTOMER' },
    })
    const store = await prisma!.store.create({
      data: {
        id: `store-tick-${Date.now()}`,
        userId: vendorUser.id,
        name: 'Tick Store',
        slug: `tick-store-${Date.now()}`,
        canOfferServices: true,
        setupComplete: true,
      },
    })
    const serviceCategory = await prisma!.serviceCategory.create({
      data: { name: 'Tick Category', slug: `tick-cat-${Date.now()}` },
    })
    const service = await prisma!.service.create({
      data: {
        id: `service-tick-${Date.now()}`,
        vendorId: store.id,
        categoryId: serviceCategory.id,
        title: 'Tick Service',
        slug: `tick-svc-${Date.now()}`,
        description: 'x',
        status: 'PUBLISHED',
        isActive: true,
        bookingEnabled: true,
        durationMins: 60,
        bufferMins: 15,
        startingPrice: 5000,
      },
    })
    const rule = await prisma!.availabilityRule.create({
      data: { serviceId: service.id, dayOfWeek: 4, startTime: '09:00', endTime: '17:00', isActive: true },
    })
    const slot = await prisma!.bookingSlot.create({
      data: {
        id: `slot-tick-${Date.now()}`,
        serviceId: service.id,
        vendorId: vendorUser.id,
        storeId: store.id,
        startAt: SLOT_START,
        endAt: SLOT_END,
        capacity: 1,
        status: 'AVAILABLE',
      },
    })
    const booking = await prisma!.booking.create({
      data: {
        id: `booking-tick-${Date.now()}`,
        slotId: slot.id,
        serviceId: service.id,
        customerId: customerUser.id,
        vendorId: vendorUser.id,
        storeId: store.id,
        quantity: 1,
        totalAmount: 5000,
        currency: 'GHS',
        status: 'CONFIRMED',
        startAt: SLOT_START,
        endAt: SLOT_END,
        servicePrice: 5000,
        travelFee: 0,
        depositAmount: 0,
        balanceDue: 0,
      },
    })
    const reminderSlot = await prisma!.bookingSlot.create({
      data: {
        id: `slot-tick-reminder-${Date.now()}`,
        serviceId: service.id,
        vendorId: vendorUser.id,
        storeId: store.id,
        startAt: REMINDER_START,
        endAt: new Date(REMINDER_START.getTime() + 60 * 60 * 1000),
        capacity: 1,
        status: 'AVAILABLE',
      },
    })
    const reminderBooking = await prisma!.booking.create({
      data: {
        id: `booking-tick-reminder-${Date.now()}`,
        slotId: reminderSlot.id,
        serviceId: service.id,
        customerId: customerUser.id,
        vendorId: vendorUser.id,
        storeId: store.id,
        quantity: 1,
        totalAmount: 5000,
        currency: 'GHS',
        status: 'CONFIRMED',
        startAt: REMINDER_START,
        endAt: new Date(REMINDER_START.getTime() + 60 * 60 * 1000),
        servicePrice: 5000,
        travelFee: 0,
        depositAmount: 0,
        balanceDue: 0,
      },
    })

    // createdAt is DB-default; set it >24h before start so the 24h reminder window applies.
    await prisma!.booking.update({
      where: { id: reminderBooking.id },
      data: { createdAt: new Date('2026-12-30T10:00:00Z') },
    })

    ids = {
      vendorUserId: vendorUser.id,
      customerUserId: customerUser.id,
      storeId: store.id,
      serviceCategoryId: serviceCategory.id,
      serviceId: service.id,
      ruleId: rule.id,
      slotId: slot.id,
      bookingId: booking.id,
      reminderBookingId: reminderBooking.id,
    }
  })

  afterAll(async () => {
    if (!isIntegrationEnabled || !prisma || !ids) return
    try {
      await prisma.notification.deleteMany({
        where: {
          userId: { in: [ids.customerUserId, ids.vendorUserId] },
          type: 'BOOKING_REMINDER',
        },
      })
      await prisma.booking.delete({ where: { id: ids.bookingId } })
      await prisma.booking.delete({ where: { id: ids.reminderBookingId } })
      // scope=daily generates additional slots for the service; remove them all.
      await prisma.bookingSlot.deleteMany({ where: { serviceId: ids.serviceId } })
      await prisma.availabilityRule.delete({ where: { id: ids.ruleId } })
      await prisma.service.delete({ where: { id: ids.serviceId } })
      await prisma.serviceCategory.delete({ where: { id: ids.serviceCategoryId } })
      await prisma.store.delete({ where: { id: ids.storeId } })
      await prisma.user.delete({ where: { id: ids.customerUserId } })
      await prisma.user.delete({ where: { id: ids.vendorUserId } })
    } finally {
      await prisma.$disconnect()
    }
  })

  beforeEach(() => {
    process.env.CRON_SECRET = SECRET
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.CRON_SECRET
  })

  it('returns 500 when CRON_SECRET is not set', async () => {
    delete process.env.CRON_SECRET
    const res = await POST(buildRequest('Bearer any-token'))
    const body = await res.json()
    expect(res.status).toBe(500)
    expect(body.error).toBe('Server misconfigured')
  })

  it('returns 401 when the bearer token does not match CRON_SECRET', async () => {
    const res = await POST(buildRequest('Bearer wrong-token'))
    const body = await res.json()
    expect(res.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 401 when no authorization header is sent', async () => {
    const res = await POST(buildRequest(null))
    const body = await res.json()
    expect(res.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('sends the stuck nudge exactly once across two concurrent runs and does not change booking status', async () => {
    if (!isIntegrationEnabled || !prisma || !ids) return

    // Reset any pre-set reminder/stuck-nudge stamps from prior runs or external
    // sources so this test starts from a clean null state.
    await prisma!.booking.update({
      where: { id: ids.bookingId },
      data: { stuckNudgeAt: null },
    })

    // Keep sendBookingReminders from firing during this stuck-nudge test so it
    // does not leave booking-notification ledger entries that block the reminder test.
    await prisma!.booking.update({
      where: { id: ids.reminderBookingId },
      data: { reminderSentAt: new Date() },
    })

    // Clean up any leftover reminders from prior runs for these users.
    await prisma.notification.deleteMany({
      where: {
        userId: { in: [ids.customerUserId, ids.vendorUserId] },
        type: 'BOOKING_REMINDER',
      },
    })

    const stuckBefore = await prisma.notification.count({
      where: {
        userId: { in: [ids.customerUserId, ids.vendorUserId] },
        type: 'BOOKING_REMINDER',
        message: { contains: 'take place' },
      },
    })
    expect(stuckBefore).toBe(0)

    const req = buildRequest('Bearer correct-secret')
    const [r1, r2] = await Promise.all([POST(req), POST(buildRequest('Bearer correct-secret', 'http://localhost/api/cron/booking-tick'))])

    expect(r1.status).toBe(200)
    expect(r2.status).toBe(200)

    const stuckAfter = await prisma.notification.count({
      where: {
        userId: { in: [ids.customerUserId, ids.vendorUserId] },
        type: 'BOOKING_REMINDER',
        message: { contains: 'take place' },
      },
    })
    // Two concurrent runs notify exactly once per recipient (2 total), not four.
    expect(stuckAfter).toBe(2)

    const booking = await prisma.booking.findUnique({ where: { id: ids.bookingId } })
    expect(booking?.status).toBe('CONFIRMED') // notify only, no status change
    expect(booking?.stuckNudgeAt).not.toBeNull()
  })

  it('sends the 24h reminder to customer and vendor exactly once across two concurrent runs', async () => {
    if (!isIntegrationEnabled || !prisma || !ids) return

    // Reset any pre-set reminder stamp so this test starts from a clean null state.
    await prisma!.booking.update({
      where: { id: ids.reminderBookingId },
      data: { reminderSentAt: null },
    })

    // Clean up any leftover reminders from prior runs for both users.
    await prisma.notification.deleteMany({
      where: {
        userId: { in: [ids.customerUserId, ids.vendorUserId] },
        type: 'BOOKING_REMINDER',
      },
    })
    // Clear the booking-notification ledger so sendBookingReminders can re-record.
    await prisma.bookingNotification.deleteMany({
      where: {
        bookingId: ids.reminderBookingId,
      },
    })

    const reminderBefore = await prisma.notification.count({
      where: {
        userId: { in: [ids.customerUserId, ids.vendorUserId] },
        type: 'BOOKING_REMINDER',
        message: { contains: 'starts within 24 hours' },
      },
    })
    expect(reminderBefore).toBe(0)

    const req = buildRequest('Bearer correct-secret')
    const [r1, r2] = await Promise.all([POST(req), POST(buildRequest('Bearer correct-secret', 'http://localhost/api/cron/booking-tick'))])

    expect(r1.status).toBe(200)
    expect(r2.status).toBe(200)

    const customerAfter = await prisma.notification.count({
      where: {
        userId: ids.customerUserId,
        type: 'BOOKING_REMINDER',
        message: { contains: 'starts within 24 hours' },
      },
    })
    // Two concurrent runs notify the customer exactly once, not twice.
    expect(customerAfter).toBe(1)

    const vendorAfter = await prisma.notification.count({
      where: {
        userId: ids.vendorUserId,
        type: 'BOOKING_REMINDER',
        message: { contains: 'starting within 24 hours' },
      },
    })
    // Two concurrent runs notify the vendor exactly once, not twice.
    expect(vendorAfter).toBe(1)

    const booking = await prisma.booking.findUnique({ where: { id: ids.reminderBookingId } })
    expect(booking?.reminderSentAt).not.toBeNull()
  })

  it('creates no duplicate slots when scope=daily runs twice', async () => {
    if (!isIntegrationEnabled || !prisma || !ids) return

    const slotsBefore = await prisma.bookingSlot.count({ where: { serviceId: ids.serviceId } })

    await POST(buildRequest('Bearer correct-secret', 'http://localhost/api/cron/booking-tick?scope=daily'))
    const slotsAfterFirst = await prisma.bookingSlot.count({ where: { serviceId: ids.serviceId } })
    expect(slotsAfterFirst).toBeGreaterThan(slotsBefore)

    await POST(buildRequest('Bearer correct-secret', 'http://localhost/api/cron/booking-tick?scope=daily'))
    const slotsAfterSecond = await prisma.bookingSlot.count({ where: { serviceId: ids.serviceId } })
    // Second daily run must not duplicate slots.
    expect(slotsAfterSecond).toBe(slotsAfterFirst)
  })
})
