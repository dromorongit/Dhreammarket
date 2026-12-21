import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'

const mocks = vi.hoisted(() => ({
  notificationCreateMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    notification: { createMany: mocks.notificationCreateMany },
  }),
}))

const logger = vi.hoisted(() => ({ errors: [] as string[], infos: [] as string[] }))

vi.mock('@/lib/logger', () => ({
  logError: vi.fn((message: string, meta?: Record<string, unknown>) => {
    logger.errors.push([String(message), JSON.stringify(meta ?? {})].join(' '))
  }),
  logInfo: vi.fn((message: string, meta?: Record<string, unknown>) => {
    logger.infos.push([String(message), JSON.stringify(meta ?? {})].join(' '))
  }),
}))

let sendBookingCreatedNotifications: typeof import('./notifications').sendBookingCreatedNotifications
let sendBookingConfirmedNotifications: typeof import('./notifications').sendBookingConfirmedNotifications
let sendBookingCancelledNotifications: typeof import('./notifications').sendBookingCancelledNotifications
let sendBookingCompletedNotifications: typeof import('./notifications').sendBookingCompletedNotifications
let sendBookingReminderNotifications: typeof import('./notifications').sendBookingReminderNotifications
let sendSlotAvailableNotifications: typeof import('./notifications').sendSlotAvailableNotifications

beforeAll(async () => {
  const mod = await import('./notifications')
  sendBookingCreatedNotifications = mod.sendBookingCreatedNotifications
  sendBookingConfirmedNotifications = mod.sendBookingConfirmedNotifications
  sendBookingCancelledNotifications = mod.sendBookingCancelledNotifications
  sendBookingCompletedNotifications = mod.sendBookingCompletedNotifications
  sendBookingReminderNotifications = mod.sendBookingReminderNotifications
  sendSlotAvailableNotifications = mod.sendSlotAvailableNotifications
})

function resetMocks() {
  vi.clearAllMocks()
  logger.errors.length = 0
  logger.infos.length = 0
}

describe('sendBookingCreatedNotifications', () => {
  beforeEach(resetMocks)

  it('creates notifications for customer and vendor', async () => {
    await sendBookingCreatedNotifications('booking_1', 'customer_1', 'vendor_1', 'Test Service')

    expect(mocks.notificationCreateMany).toHaveBeenCalledOnce()
    const call = mocks.notificationCreateMany.mock.calls[0][0]
    expect(call.data).toHaveLength(2)

    const customerNotif = call.data.find((n: any) => n.userId === 'customer_1')
    const vendorNotif = call.data.find((n: any) => n.userId === 'vendor_1')

    expect(customerNotif).toBeDefined()
    expect(customerNotif.type).toBe('BOOKING_CREATED')
    expect(customerNotif.title).toBe('Booking Request Submitted')
    expect(customerNotif.message).toBe('Your booking request for "Test Service" has been submitted. Complete payment to confirm.')

    expect(vendorNotif).toBeDefined()
    expect(vendorNotif.type).toBe('BOOKING_CREATED')
    expect(vendorNotif.title).toBe('New Booking Request')
    expect(vendorNotif.message).toBe('A new booking request has been received for your service "Test Service".')
  })
})

describe('sendBookingConfirmedNotifications', () => {
  beforeEach(resetMocks)

  it('creates confirmation notifications for customer and vendor', async () => {
    await sendBookingConfirmedNotifications('booking_1', 'customer_1', 'vendor_1', 'Test Service')

    expect(mocks.notificationCreateMany).toHaveBeenCalledOnce()
    const call = mocks.notificationCreateMany.mock.calls[0][0]
    expect(call.data).toHaveLength(2)

    const customerNotif = call.data.find((n: any) => n.userId === 'customer_1')
    const vendorNotif = call.data.find((n: any) => n.userId === 'vendor_1')

    expect(customerNotif.type).toBe('BOOKING_CONFIRMED')
    expect(customerNotif.title).toBe('Booking Confirmed')
    expect(customerNotif.message).toBe('Your booking for "Test Service" has been confirmed.')

    expect(vendorNotif.type).toBe('BOOKING_CONFIRMED')
    expect(vendorNotif.title).toBe('Booking Confirmed')
    expect(vendorNotif.message).toBe('A booking for your service "Test Service" has been confirmed.')
  })
})

describe('sendBookingCancelledNotifications', () => {
  beforeEach(resetMocks)

  it('creates cancellation notifications with reason and customer as canceller', async () => {
    await sendBookingCancelledNotifications('booking_1', 'customer_1', 'vendor_1', 'Test Service', 'Changed mind', 'customer')

    expect(mocks.notificationCreateMany).toHaveBeenCalledOnce()
    const call = mocks.notificationCreateMany.mock.calls[0][0]
    expect(call.data).toHaveLength(2)

    const customerNotif = call.data.find((n: any) => n.userId === 'customer_1')
    const vendorNotif = call.data.find((n: any) => n.userId === 'vendor_1')

    expect(customerNotif.message).toContain('by you')
    expect(customerNotif.message).toContain('Reason: Changed mind')
    expect(vendorNotif.message).toContain('by you')
    expect(vendorNotif.message).toContain('Reason: Changed mind')
  })

  it('creates cancellation notifications with vendor as canceller', async () => {
    await sendBookingCancelledNotifications('booking_1', 'customer_1', 'vendor_1', 'Test Service', 'Schedule conflict', 'vendor')

    const call = mocks.notificationCreateMany.mock.calls[0][0]
    const customerNotif = call.data.find((n: any) => n.userId === 'customer_1')
    const vendorNotif = call.data.find((n: any) => n.userId === 'vendor_1')

    expect(customerNotif.message).toContain('by the vendor')
    expect(vendorNotif.message).toContain('by the vendor')
  })

  it('creates cancellation notifications with admin as canceller', async () => {
    await sendBookingCancelledNotifications('booking_1', 'customer_1', 'vendor_1', 'Test Service', 'Policy violation', 'admin')

    const call = mocks.notificationCreateMany.mock.calls[0][0]
    const customerNotif = call.data.find((n: any) => n.userId === 'customer_1')
    const vendorNotif = call.data.find((n: any) => n.userId === 'vendor_1')

    expect(customerNotif.message).toContain('by admin')
    expect(vendorNotif.message).toContain('by admin')
  })

  it('works without reason', async () => {
    await sendBookingCancelledNotifications('booking_1', 'customer_1', 'vendor_1', 'Test Service')

    const call = mocks.notificationCreateMany.mock.calls[0][0]
    const customerNotif = call.data.find((n: any) => n.userId === 'customer_1')

    expect(customerNotif.message).not.toContain('Reason:')
  })
})

describe('sendBookingCompletedNotifications', () => {
  beforeEach(resetMocks)

  it('creates completion notifications', async () => {
    await sendBookingCompletedNotifications('booking_1', 'customer_1', 'vendor_1', 'Test Service')

    expect(mocks.notificationCreateMany).toHaveBeenCalledOnce()
    const call = mocks.notificationCreateMany.mock.calls[0][0]
    expect(call.data).toHaveLength(2)

    const customerNotif = call.data.find((n: any) => n.userId === 'customer_1')
    const vendorNotif = call.data.find((n: any) => n.userId === 'vendor_1')

    expect(customerNotif.type).toBe('BOOKING_COMPLETED')
    expect(customerNotif.title).toBe('Booking Completed')
    expect(customerNotif.message).toBe('Your booking for "Test Service" has been marked as completed.')

    expect(vendorNotif.type).toBe('BOOKING_COMPLETED')
    expect(vendorNotif.title).toBe('Booking Completed')
    expect(vendorNotif.message).toBe('Booking for your service "Test Service" has been completed.')
  })
})

describe('sendBookingReminderNotifications', () => {
  beforeEach(resetMocks)

  it('creates reminder notifications with formatted date/time in Africa/Accra timezone', async () => {
    const startAt = new Date('2025-01-15T10:00:00.000Z') // 10:00 UTC = 10:00 Africa/Accra (no DST)
    await sendBookingReminderNotifications('booking_1', 'customer_1', 'vendor_1', 'Test Service', startAt)

    expect(mocks.notificationCreateMany).toHaveBeenCalledOnce()
    const call = mocks.notificationCreateMany.mock.calls[0][0]
    expect(call.data).toHaveLength(2)

    const customerNotif = call.data.find((n: any) => n.userId === 'customer_1')
    const vendorNotif = call.data.find((n: any) => n.userId === 'vendor_1')

    expect(customerNotif.type).toBe('BOOKING_REMINDER')
    expect(customerNotif.title).toBe('Booking Reminder')
    expect(customerNotif.message).toContain('Test Service')
    expect(customerNotif.message).toContain('Wednesday') // Jan 15, 2025 is a Wednesday
    expect(customerNotif.message).toContain('January')
    expect(customerNotif.message).toContain('15')
    expect(customerNotif.message).toContain('2025')
    expect(customerNotif.message).toContain('10:00') // Time in Africa/Accra

    expect(vendorNotif.message).toContain('Test Service')
    expect(vendorNotif.message).toContain('10:00')
  })
})

describe('sendSlotAvailableNotifications', () => {
  beforeEach(resetMocks)

  it('creates notifications for all customer IDs', async () => {
    const startAt = new Date('2025-01-15T10:00:00.000Z')
    await sendSlotAvailableNotifications('service_1', ['customer_1', 'customer_2', 'customer_3'], 'Test Service', startAt)

    expect(mocks.notificationCreateMany).toHaveBeenCalledOnce()
    const call = mocks.notificationCreateMany.mock.calls[0][0]
    expect(call.data).toHaveLength(3)

    call.data.forEach((n: any, i: number) => {
      expect(n.userId).toBe(`customer_${i + 1}`)
      expect(n.type).toBe('SLOT_AVAILABLE')
      expect(n.title).toBe('New Slot Available')
      expect(n.message).toContain('Test Service')
      expect(n.message).toContain('Wednesday')
      expect(n.message).toContain('10:00')
    })
  })

  it('does nothing when customerIds is empty', async () => {
    const startAt = new Date('2025-01-15T10:00:00.000Z')
    await sendSlotAvailableNotifications('service_1', [], 'Test Service', startAt)

    expect(mocks.notificationCreateMany).not.toHaveBeenCalled()
  })
})