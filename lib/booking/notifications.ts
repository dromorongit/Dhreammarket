import { getPrisma } from '@/lib/prisma'
import { NotificationType } from '@prisma/client'
import { formatNotificationMessage } from '@/lib/notifications'

export async function sendBookingCreatedNotifications(
  bookingId: string,
  customerId: string,
  vendorId: string,
  serviceTitle: string
): Promise<void> {
  await getPrisma().notification.createMany({
    data: [
      {
        userId: customerId,
        type: NotificationType.BOOKING_CREATED,
        title: 'Booking Request Submitted',
        message: `Your booking request for "${serviceTitle}" has been submitted. Complete payment to confirm.`,
      },
      {
        userId: vendorId,
        type: NotificationType.BOOKING_CREATED,
        title: 'New Booking Request',
        message: `A new booking request has been received for your service "${serviceTitle}".`,
      },
    ],
  })
}

export async function sendBookingConfirmedNotifications(
  bookingId: string,
  customerId: string,
  vendorId: string,
  serviceTitle: string
): Promise<void> {
  await getPrisma().notification.createMany({
    data: [
      {
        userId: customerId,
        type: NotificationType.BOOKING_CONFIRMED,
        title: 'Booking Confirmed',
        message: `Your booking for "${serviceTitle}" has been confirmed.`,
      },
      {
        userId: vendorId,
        type: NotificationType.BOOKING_CONFIRMED,
        title: 'Booking Confirmed',
        message: `A booking for your service "${serviceTitle}" has been confirmed.`,
      },
    ],
  })
}

export async function sendBookingCancelledNotifications(
  bookingId: string,
  customerId: string,
  vendorId: string,
  serviceTitle: string,
  reason?: string,
  cancelledBy: 'customer' | 'vendor' | 'admin' = 'customer'
): Promise<void> {
  const reasonText = reason ? ` Reason: ${reason}` : ''
  const byText = cancelledBy === 'customer' ? 'by you' : cancelledBy === 'vendor' ? 'by the vendor' : 'by admin'

  await getPrisma().notification.createMany({
    data: [
      {
        userId: customerId,
        type: NotificationType.BOOKING_CANCELLED,
        title: 'Booking Cancelled',
        message: `Your booking for "${serviceTitle}" has been cancelled ${byText}.${reasonText}`,
      },
      {
        userId: vendorId,
        type: NotificationType.BOOKING_CANCELLED,
        title: 'Booking Cancelled',
        message: `A booking for your service "${serviceTitle}" has been cancelled ${byText}.${reasonText}`,
      },
    ],
  })
}

export async function sendBookingCompletedNotifications(
  bookingId: string,
  customerId: string,
  vendorId: string,
  serviceTitle: string
): Promise<void> {
  await getPrisma().notification.createMany({
    data: [
      {
        userId: customerId,
        type: NotificationType.BOOKING_COMPLETED,
        title: 'Booking Completed',
        message: `Your booking for "${serviceTitle}" has been marked as completed.`,
      },
      {
        userId: vendorId,
        type: NotificationType.BOOKING_COMPLETED,
        title: 'Booking Completed',
        message: `Booking for your service "${serviceTitle}" has been completed.`,
      },
    ],
  })
}

export async function sendBookingReminderNotifications(
  bookingId: string,
  customerId: string,
  vendorId: string,
  serviceTitle: string,
  startAt: Date
): Promise<void> {
  const dateStr = startAt.toLocaleDateString('en-GH', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Africa/Accra',
  })
  const timeStr = startAt.toLocaleTimeString('en-GH', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Accra',
  })

  await getPrisma().notification.createMany({
    data: [
      {
        userId: customerId,
        type: NotificationType.BOOKING_REMINDER,
        title: 'Booking Reminder',
        message: `Reminder: Your booking for "${serviceTitle}" is scheduled for ${dateStr} at ${timeStr}.`,
      },
      {
        userId: vendorId,
        type: NotificationType.BOOKING_REMINDER,
        title: 'Booking Reminder',
        message: `Reminder: You have a booking for "${serviceTitle}" scheduled for ${dateStr} at ${timeStr}.`,
      },
    ],
  })
}

export async function sendSlotAvailableNotifications(
  serviceId: string,
  customerIds: string[],
  serviceTitle: string,
  startAt: Date
): Promise<void> {
  const dateStr = startAt.toLocaleDateString('en-GH', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Africa/Accra',
  })
  const timeStr = startAt.toLocaleTimeString('en-GH', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Accra',
  })

  if (customerIds.length === 0) return

  await getPrisma().notification.createMany({
    data: customerIds.map((customerId) => ({
      userId: customerId,
      type: NotificationType.SLOT_AVAILABLE,
      title: 'New Slot Available',
      message: `A new slot for "${serviceTitle}" is available on ${dateStr} at ${timeStr}. Book now!`,
    })),
  })
}