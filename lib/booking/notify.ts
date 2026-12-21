import { getPrisma } from '@/lib/prisma'
import { NotificationType } from '@prisma/client'
import { logError } from '@/lib/logger'
import { BOOKING_TIMEZONE } from './types'

type ReminderWindow = '24h' | '1h' | null
type RecipientRole = 'CUSTOMER' | 'VENDOR'

const baseUrl = process.env.NEXT_PUBLIC_APP_URL || ''

function bookingLink(bookingId: string, role: RecipientRole): string {
  if (role === 'VENDOR') return `${baseUrl}/dashboard/vendor/service-requests/${bookingId}`
  return `${baseUrl}/bookings/${bookingId}`
}

function withLink(message: string, bookingId: string, role: RecipientRole): string {
  return `${message} View booking: ${bookingLink(bookingId, role)}`
}

function formatReminderDateTime(startAt: Date): string {
  const dateStr = startAt.toLocaleDateString('en-GH', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: BOOKING_TIMEZONE,
  })
  const timeStr = startAt.toLocaleTimeString('en-GH', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: BOOKING_TIMEZONE,
  })
  return `${dateStr} at ${timeStr}`
}

export function getReminderWindow(startAt: Date, now: Date = new Date()): ReminderWindow {
  const diffMs = startAt.getTime() - now.getTime()
  const diffHours = diffMs / (1000 * 60 * 60)
  if (diffHours <= 0) return null
  if (diffHours <= 1) return '1h'
  if (diffHours <= 24) return '24h'
  return null
}

function reminderDedupeKey(window: ReminderWindow, startAt: Date | null): string {
  if (!startAt || !window) return ''
  return `${window}|${startAt.toISOString()}`
}

function rescheduleDedupeKey(startAt: Date | null): string {
  if (!startAt) return ''
  return `resched|${startAt.toISOString()}`
}

async function recordSent(
  bookingId: string,
  type: NotificationType,
  recipientUserId: string,
  dedupeKey: string
): Promise<boolean> {
  try {
    const result = await getPrisma().bookingNotification.createMany({
      data: [{ bookingId, type, recipientUserId, dedupeKey }],
      skipDuplicates: true,
    })
    return result.count > 0
  } catch (error) {
    logError('Failed to record booking notification ledger entry', error, { bookingId, type, recipientUserId })
    return false
  }
}

async function deliver(
  userId: string,
  type: NotificationType,
  title: string,
  message: string
): Promise<void> {
  try {
    await getPrisma().notification.create({
      data: { userId, type, title, message },
    })
  } catch (error) {
    logError('Failed to create in-app booking notification', error, { userId, type, title })
  }
}

async function send(
  bookingId: string,
  serviceTitle: string,
  type: NotificationType,
  recipientUserId: string | null,
  title: string,
  message: string,
  dedupeKey: string,
  role: RecipientRole
): Promise<void> {
  if (!recipientUserId) return
  const recorded = await recordSent(bookingId, type, recipientUserId, dedupeKey)
  if (!recorded) return
  await deliver(recipientUserId, type, title, withLink(message, bookingId, role))
}

export async function sendBookingRequestedNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string
): Promise<void> {
  await send(bookingId, serviceTitle, NotificationType.BOOKING_CREATED, customerId, 'Booking Request Submitted', `Your booking request for "${serviceTitle}" has been submitted. Complete payment to confirm.`, '', 'CUSTOMER')
  await send(bookingId, serviceTitle, NotificationType.BOOKING_CREATED, vendorId, 'New Booking Request', `A new booking request has been received for your service "${serviceTitle}".`, '', 'VENDOR')
}

export async function sendBookingConfirmedNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string
): Promise<void> {
  await send(bookingId, serviceTitle, NotificationType.BOOKING_CONFIRMED, customerId, 'Booking Confirmed', `Your booking for "${serviceTitle}" has been confirmed.`, '', 'CUSTOMER')
  await send(bookingId, serviceTitle, NotificationType.BOOKING_CONFIRMED, vendorId, 'Booking Confirmed', `A booking for your service "${serviceTitle}" has been confirmed.`, '', 'VENDOR')
}

export async function sendBookingDeclinedNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string,
  reason?: string
): Promise<void> {
  const reasonText = reason ? ` Reason: ${reason}` : ''
  await send(bookingId, serviceTitle, NotificationType.BOOKING_DECLINED, customerId, 'Booking Declined', `Your booking request for "${serviceTitle}" was declined by the vendor.${reasonText}`, '', 'CUSTOMER')
  await send(bookingId, serviceTitle, NotificationType.BOOKING_DECLINED, vendorId, 'Booking Declined', `You declined the booking request for "${serviceTitle}".${reasonText}`, '', 'VENDOR')
}

export async function sendBookingRescheduledNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string,
  startAt?: Date
): Promise<void> {
  const timeText = startAt ? ` for ${formatReminderDateTime(startAt)}` : ''
  const key = rescheduleDedupeKey(startAt ?? null)
  await send(bookingId, serviceTitle, NotificationType.BOOKING_RESCHEDULED, customerId, 'Booking Rescheduled', `Your booking for "${serviceTitle}" has been rescheduled${timeText}.`, key, 'CUSTOMER')
  await send(bookingId, serviceTitle, NotificationType.BOOKING_RESCHEDULED, vendorId, 'Booking Rescheduled', `A booking for your service "${serviceTitle}" has been rescheduled${timeText}.`, key, 'VENDOR')
}

export async function sendBookingCancelledNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string,
  refundAmount: number | string | null,
  cancelledBy: 'customer' | 'vendor' | 'admin' = 'customer',
  reason?: string
): Promise<void> {
  const reasonText = reason ? ` Reason: ${reason}` : ''
  const byText = cancelledBy === 'customer' ? 'by you' : cancelledBy === 'vendor' ? 'by the vendor' : 'by admin'
  const refundText = refundAmount != null ? ` Refund amount: GHS ${refundAmount}` : ''
  await send(bookingId, serviceTitle, NotificationType.BOOKING_CANCELLED, customerId, 'Booking Cancelled', `Your booking for "${serviceTitle}" has been cancelled ${byText}.${refundText}${reasonText}`, '', 'CUSTOMER')
  await send(bookingId, serviceTitle, NotificationType.BOOKING_CANCELLED, vendorId, 'Booking Cancelled', `A booking for your service "${serviceTitle}" has been cancelled ${byText}.${refundText}${reasonText}`, '', 'VENDOR')
}

export async function sendBookingRefundCompletedNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string,
  refundAmount?: number | string | null
): Promise<void> {
  const refundText = refundAmount != null ? ` Refund amount: GHS ${refundAmount}` : ''
  await send(bookingId, serviceTitle, NotificationType.REFUND_COMPLETED, customerId, 'Refund Completed', `Your refund for the booking "${serviceTitle}" has been completed.${refundText}`, '', 'CUSTOMER')
  await send(bookingId, serviceTitle, NotificationType.REFUND_COMPLETED, vendorId, 'Refund Completed', `The refund for booking "${serviceTitle}" has been completed.${refundText}`, '', 'VENDOR')
}

export async function sendBookingCompletedNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string
): Promise<void> {
  await send(bookingId, serviceTitle, NotificationType.BOOKING_COMPLETED, customerId, 'Booking Completed', `Your booking for "${serviceTitle}" is completed. Please leave a review for the service.`, '', 'CUSTOMER')
  await send(bookingId, serviceTitle, NotificationType.BOOKING_COMPLETED, vendorId, 'Booking Completed', `Booking for your service "${serviceTitle}" is completed. Ask the customer for a review.`, '', 'VENDOR')
}

export async function sendBookingDisputeOpenedNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string,
  reason?: string
): Promise<void> {
  const reasonText = reason ? ` Reason: ${reason}` : ''
  await send(bookingId, serviceTitle, NotificationType.DISPUTE_OPENED, customerId, 'Dispute Opened', `A dispute has been opened for your booking "${serviceTitle}".${reasonText}`, '', 'CUSTOMER')
  await send(bookingId, serviceTitle, NotificationType.DISPUTE_OPENED, vendorId, 'Dispute Opened', `A dispute has been opened for booking "${serviceTitle}".${reasonText}`, '', 'VENDOR')
}

export async function sendBookingDisputeResolvedNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string
): Promise<void> {
  await send(bookingId, serviceTitle, NotificationType.DISPUTE_RESOLVED, customerId, 'Dispute Resolved', `The dispute for your booking "${serviceTitle}" has been resolved.`, '', 'CUSTOMER')
  await send(bookingId, serviceTitle, NotificationType.DISPUTE_RESOLVED, vendorId, 'Dispute Resolved', `The dispute for booking "${serviceTitle}" has been resolved.`, '', 'VENDOR')
}

export async function sendBookingReminderNotification(
  bookingId: string,
  customerId: string | null,
  vendorId: string,
  serviceTitle: string,
  startAt: Date,
  createdAt: Date = new Date()
): Promise<void> {
  const now = new Date()
  const diffMs = startAt.getTime() - now.getTime()
  const diffHours = diffMs / (1000 * 60 * 60)
  const createdLeadHours = (startAt.getTime() - createdAt.getTime()) / (1000 * 60 * 60)

  const in24hWindow = diffHours > 0 && diffHours <= 24
  const in1hWindow = diffHours > 0 && diffHours <= 1
  const createdMoreThan24hBefore = createdLeadHours > 24

  const windows: ReminderWindow[] = []
  if (in24hWindow && createdMoreThan24hBefore) windows.push('24h')
  if (in1hWindow) windows.push('1h')

  const timeText = formatReminderDateTime(startAt)
  for (const window of windows) {
    const when = window === '1h' ? 'in 1 hour' : 'within 24 hours'
    const key = reminderDedupeKey(window, startAt)
    await send(bookingId, serviceTitle, NotificationType.BOOKING_REMINDER, customerId, 'Booking Reminder', `Reminder: Your booking for "${serviceTitle}" starts ${when} on ${timeText}.`, key, 'CUSTOMER')
    await send(bookingId, serviceTitle, NotificationType.BOOKING_REMINDER, vendorId, 'Booking Reminder', `Reminder: You have a booking for "${serviceTitle}" starting ${when} on ${timeText}.`, key, 'VENDOR')
  }
}
