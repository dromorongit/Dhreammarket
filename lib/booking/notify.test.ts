import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NotificationType } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  bookingNotificationCreateMany: vi.fn(),
  notificationCreate: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    bookingNotification: { createMany: mocks.bookingNotificationCreateMany },
    notification: { create: mocks.notificationCreate },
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

let sendBookingRequestedNotification: typeof import('./notify').sendBookingRequestedNotification
let sendBookingConfirmedNotification: typeof import('./notify').sendBookingConfirmedNotification
let sendBookingDeclinedNotification: typeof import('./notify').sendBookingDeclinedNotification
let sendBookingRescheduledNotification: typeof import('./notify').sendBookingRescheduledNotification
let sendBookingCancelledNotification: typeof import('./notify').sendBookingCancelledNotification
let sendBookingRefundCompletedNotification: typeof import('./notify').sendBookingRefundCompletedNotification
let sendBookingCompletedNotification: typeof import('./notify').sendBookingCompletedNotification
let sendBookingDisputeOpenedNotification: typeof import('./notify').sendBookingDisputeOpenedNotification
let sendBookingDisputeResolvedNotification: typeof import('./notify').sendBookingDisputeResolvedNotification
let sendBookingReminderNotification: typeof import('./notify').sendBookingReminderNotification
let getReminderWindow: typeof import('./notify').getReminderWindow

beforeEach(async () => {
  vi.clearAllMocks()
  logger.errors.length = 0
  logger.infos.length = 0
  const mod = await import('./notify')
  sendBookingRequestedNotification = mod.sendBookingRequestedNotification
  sendBookingConfirmedNotification = mod.sendBookingConfirmedNotification
  sendBookingDeclinedNotification = mod.sendBookingDeclinedNotification
  sendBookingRescheduledNotification = mod.sendBookingRescheduledNotification
  sendBookingCancelledNotification = mod.sendBookingCancelledNotification
  sendBookingRefundCompletedNotification = mod.sendBookingRefundCompletedNotification
  sendBookingCompletedNotification = mod.sendBookingCompletedNotification
  sendBookingDisputeOpenedNotification = mod.sendBookingDisputeOpenedNotification
  sendBookingDisputeResolvedNotification = mod.sendBookingDisputeResolvedNotification
  sendBookingReminderNotification = mod.sendBookingReminderNotification
  getReminderWindow = mod.getReminderWindow
})

afterEach(() => {
  vi.useRealTimers()
})

function setLedger(firstCallCount: number) {
  let calls = 0
  mocks.bookingNotificationCreateMany.mockImplementation(() => {
    calls += 1
    return { count: calls <= firstCallCount ? 1 : 0 }
  })
}

function dataOf(call: any): any {
  return call[0] && call[0].data ? call[0].data : call[0]
}

describe('idempotency', () => {
  it('does not create duplicate notifications for the same booking, type, and recipient', async () => {
    setLedger(2)

    await sendBookingRequestedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service')
    await sendBookingRequestedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service')

    expect(mocks.notificationCreate).toHaveBeenCalledTimes(2)
    const customerCalls = mocks.notificationCreate.mock.calls.filter((c: any) => dataOf(c).userId === 'customer_1')
    expect(customerCalls).toHaveLength(1)
    const vendorCalls = mocks.notificationCreate.mock.calls.filter((c: any) => dataOf(c).userId === 'vendor_1')
    expect(vendorCalls).toHaveLength(1)
  })

  it('still notifies a different recipient for the same booking and type', async () => {
    setLedger(4)

    await sendBookingRequestedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service')
    await sendBookingRequestedNotification('booking_1', 'customer_2', 'vendor_1', 'Test Service')

    expect(mocks.notificationCreate).toHaveBeenCalledTimes(4)
  })
})

describe('guest bookings', () => {
  it('skips customer notifications when customerId is null but still alerts the vendor', async () => {
    setLedger(1)

    await sendBookingRequestedNotification('booking_1', null, 'vendor_1', 'Test Service')

    expect(mocks.notificationCreate).toHaveBeenCalledTimes(1)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).userId).toBe('vendor_1')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).type).toBe(NotificationType.BOOKING_CREATED)
  })

  it('skips customer notifications for cancelled guest bookings', async () => {
    setLedger(1)

    await sendBookingCancelledNotification('booking_1', null, 'vendor_1', 'Test Service', 5000)

    expect(mocks.notificationCreate).toHaveBeenCalledTimes(1)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).userId).toBe('vendor_1')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).title).toBe('Booking Cancelled')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('Refund amount: GHS 5000')
  })
})

describe('notify failure never throws', () => {
  it('does not throw when the ledger write fails', async () => {
    mocks.bookingNotificationCreateMany.mockRejectedValue(new Error('db down'))

    await expect(
      sendBookingRequestedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service')
    ).resolves.not.toThrow()

    expect(logger.errors.length).toBeGreaterThan(0)
    expect(mocks.notificationCreate).not.toHaveBeenCalled()
  })

  it('does not throw when notification creation fails after the ledger records the send', async () => {
    setLedger(1)
    mocks.notificationCreate.mockRejectedValue(new Error('notification db down'))

    await expect(
      sendBookingRequestedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service')
    ).resolves.not.toThrow()

    expect(logger.errors.length).toBeGreaterThan(0)
  })
})

describe('event content', () => {
  beforeEach(() => {
    setLedger(10)
  })

  it('booking confirmed sends to customer and vendor', async () => {
    await sendBookingConfirmedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service')
    expect(mocks.notificationCreate).toHaveBeenCalledTimes(2)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).title).toBe('Booking Confirmed')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('Test Service')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('/bookings/booking_1')
  })

  it('booking declined uses BOOKING_DECLINED type', async () => {
    await sendBookingDeclinedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service', 'No capacity')
    expect(mocks.notificationCreate).toHaveBeenCalledTimes(2)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).type).toBe(NotificationType.BOOKING_DECLINED)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('declined by the vendor')
  })

  it('booking rescheduled uses BOOKING_RESCHEDULED type', async () => {
    const startAt = new Date('2025-01-15T10:00:00.000Z')
    await sendBookingRescheduledNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service', startAt)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).type).toBe(NotificationType.BOOKING_RESCHEDULED)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('rescheduled')
  })

  it('booking cancelled includes refund amount', async () => {
    await sendBookingCancelledNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service', 12500, 'vendor', 'Schedule conflict')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).type).toBe(NotificationType.BOOKING_CANCELLED)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('Refund amount: GHS 12500')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('by the vendor')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('Reason: Schedule conflict')
  })

  it('refund completed uses REFUND_COMPLETED type', async () => {
    await sendBookingRefundCompletedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service', 12500)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).type).toBe(NotificationType.REFUND_COMPLETED)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).title).toBe('Refund Completed')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('GHS 12500')
  })

  it('booking completed prompts customer to review', async () => {
    await sendBookingCompletedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service')
    const customerCall = mocks.notificationCreate.mock.calls.find((c: any) => dataOf(c).userId === 'customer_1')
    expect(dataOf(customerCall).message).toContain('leave a review')
  })

  it('dispute opened uses DISPUTE_OPENED type', async () => {
    await sendBookingDisputeOpenedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service', 'Not as described')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).type).toBe(NotificationType.DISPUTE_OPENED)
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('Not as described')
  })

  it('dispute resolved uses DISPUTE_RESOLVED type', async () => {
    await sendBookingDisputeResolvedNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service')
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).type).toBe(NotificationType.DISPUTE_RESOLVED)
  })

  it('carries a role-based booking deep link', async () => {
    await sendBookingCompletedNotification('booking_9', 'customer_1', 'vendor_1', 'Test Service')
    const customerCall = mocks.notificationCreate.mock.calls.find((c: any) => dataOf(c).userId === 'customer_1')
    const vendorCall = mocks.notificationCreate.mock.calls.find((c: any) => dataOf(c).userId === 'vendor_1')
    expect(dataOf(customerCall).message).toContain('/bookings/booking_9')
    expect(dataOf(vendorCall).message).toContain('/dashboard/vendor/service-requests/booking_9')
  })
})

describe('reminder windows', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns 1h for bookings starting within an hour', () => {
    const now = new Date('2025-01-15T10:00:00.000Z')
    vi.setSystemTime(now)
    expect(getReminderWindow(new Date(now.getTime() + 30 * 60 * 1000), now)).toBe('1h')
    expect(getReminderWindow(new Date(now.getTime() + 1 * 60 * 60 * 1000), now)).toBe('1h')
  })

  it('returns 24h for bookings starting within 24 hours but beyond 1 hour', () => {
    const now = new Date('2025-01-15T10:00:00.000Z')
    vi.setSystemTime(now)
    expect(getReminderWindow(new Date(now.getTime() + 5 * 60 * 60 * 1000), now)).toBe('24h')
    expect(getReminderWindow(new Date(now.getTime() + 24 * 60 * 60 * 1000), now)).toBe('24h')
  })

  it('returns null for past or far-future bookings', () => {
    const now = new Date('2025-01-15T10:00:00.000Z')
    vi.setSystemTime(now)
    expect(getReminderWindow(new Date(now.getTime() - 60 * 60 * 1000), now)).toBeNull()
    expect(getReminderWindow(new Date(now.getTime()), now)).toBeNull()
    expect(getReminderWindow(new Date(now.getTime() + 25 * 60 * 60 * 1000), now)).toBeNull()
  })

  it('sends only the 1h reminder for a late booking', async () => {
    setLedger(10)
    const now = new Date('2025-01-15T11:30:00.000Z')
    vi.setSystemTime(now)
    const startAt = new Date('2025-01-15T12:00:00.000Z')
    const createdAt = new Date('2025-01-15T11:00:00.000Z')
    await sendBookingReminderNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service', startAt, createdAt)

    expect(mocks.bookingNotificationCreateMany).toHaveBeenCalledTimes(2)
    expect(mocks.notificationCreate).toHaveBeenCalledTimes(2)
    const iso = startAt.toISOString()
    const keys = mocks.bookingNotificationCreateMany.mock.calls.map((c: any) => dataOf(c)[0].dedupeKey)
    expect(keys).toEqual([`1h|${iso}`, `1h|${iso}`])
    expect(dataOf(mocks.notificationCreate.mock.calls[0]).message).toContain('in 1 hour')
  })

  it('delivers both 24h and 1h reminders for a booking created more than 24h before start', async () => {
    setLedger(10)
    const now = new Date('2025-01-15T11:30:00.000Z')
    vi.setSystemTime(now)
    const startAt = new Date('2025-01-15T12:00:00.000Z')
    const createdAt = new Date('2025-01-14T10:00:00.000Z')
    await sendBookingReminderNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service', startAt, createdAt)

    expect(mocks.bookingNotificationCreateMany).toHaveBeenCalledTimes(4)
    expect(mocks.notificationCreate).toHaveBeenCalledTimes(4)
    const iso = startAt.toISOString()
    const keys = mocks.bookingNotificationCreateMany.mock.calls.map((c: any) => dataOf(c)[0].dedupeKey)
    expect(keys).toEqual([`24h|${iso}`, `24h|${iso}`, `1h|${iso}`, `1h|${iso}`])
  })

  it('reschedule notifications are keyed to the new start time', async () => {
    setLedger(10)
    const startAt1 = new Date('2025-01-15T10:00:00.000Z')
    const startAt2 = new Date('2025-01-15T14:00:00.000Z')
    await sendBookingRescheduledNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service', startAt1)
    await sendBookingRescheduledNotification('booking_1', 'customer_1', 'vendor_1', 'Test Service', startAt2)

    expect(mocks.bookingNotificationCreateMany).toHaveBeenCalledTimes(4)
    expect(mocks.notificationCreate).toHaveBeenCalledTimes(4)
    const keys = mocks.bookingNotificationCreateMany.mock.calls.map((c: any) => dataOf(c)[0].dedupeKey)
    expect(keys).toEqual([
      `resched|${startAt1.toISOString()}`,
      `resched|${startAt1.toISOString()}`,
      `resched|${startAt2.toISOString()}`,
      `resched|${startAt2.toISOString()}`,
    ])
  })
})
