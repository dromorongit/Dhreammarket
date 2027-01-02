import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  bookingFindMany: vi.fn(),
  bookingUpdateMany: vi.fn(),
  sendBookingReminderNotification: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    booking: {
      findMany: mocks.bookingFindMany,
      updateMany: mocks.bookingUpdateMany,
    },
  }),
}))

vi.mock('./notify', () => ({
  sendBookingReminderNotification: mocks.sendBookingReminderNotification,
}))

import { sendBookingReminders } from './cron'

const now = new Date('2026-12-31T12:00:00Z')
const startAt = new Date('2026-12-31T13:00:00Z')
const createdAt = new Date('2026-12-30T12:00:00Z')

const booking = {
  id: 'booking-1',
  customerId: 'customer-1',
  vendorId: 'vendor-1',
  startAt,
  createdAt,
  slot: { service: { title: 'Test Service' } },
}

describe('sendBookingReminders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.bookingFindMany.mockResolvedValue([booking])
    mocks.bookingUpdateMany.mockResolvedValue({ count: 1 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends reminder notification to both customer and vendor after claiming', async () => {
    await sendBookingReminders()

    expect(mocks.bookingFindMany).toHaveBeenCalledTimes(1)
    expect(mocks.bookingUpdateMany).toHaveBeenCalledWith({
      where: { id: 'booking-1', reminderSentAt: null },
      data: { reminderSentAt: expect.any(Date) },
    })
    expect(mocks.sendBookingReminderNotification).toHaveBeenCalledWith(
      'booking-1',
      'customer-1',
      'vendor-1',
      'Test Service',
      startAt,
      createdAt
    )
  })

  it('skips booking already claimed by another run', async () => {
    mocks.bookingUpdateMany.mockResolvedValue({ count: 0 })
    await sendBookingReminders()
    expect(mocks.sendBookingReminderNotification).not.toHaveBeenCalled()
  })

  it('does not send when no bookings found', async () => {
    mocks.bookingFindMany.mockResolvedValue([])
    await sendBookingReminders()
    expect(mocks.sendBookingReminderNotification).not.toHaveBeenCalled()
  })

  it('does not send when booking has neither customer nor vendor', async () => {
    mocks.bookingFindMany.mockResolvedValue([{ ...booking, customerId: null, vendorId: null }])
    mocks.bookingUpdateMany.mockResolvedValue({ count: 1 })
    await sendBookingReminders()
    expect(mocks.sendBookingReminderNotification).not.toHaveBeenCalled()
  })

  it('queries for CONFIRMED and RESCHEDULED bookings only', async () => {
    await sendBookingReminders()

    expect(mocks.bookingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ['CONFIRMED', 'RESCHEDULED'] } }),
      })
    )
  })

  it('sends a reminder for a RESCHEDULED booking at its new time', async () => {
    mocks.bookingFindMany.mockResolvedValue([{ ...booking, status: 'RESCHEDULED', startAt: new Date('2027-01-05T10:00:00Z') }])

    await sendBookingReminders()

    expect(mocks.sendBookingReminderNotification).toHaveBeenCalledWith(
      'booking-1',
      'customer-1',
      'vendor-1',
      'Test Service',
      new Date('2027-01-05T10:00:00Z'),
      createdAt
    )
  })

  it('never includes a PENDING booking in the reminder query', async () => {
    await sendBookingReminders()

    const where = mocks.bookingFindMany.mock.calls[0][0].where
    expect(JSON.stringify(where.status)).not.toContain('PENDING')
  })
})
