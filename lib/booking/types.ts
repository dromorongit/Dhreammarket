import { BookingSlotStatus, BookingStatus, PaymentStatus, Prisma } from '@prisma/client'

export const BOOKING_TIMEZONE = 'Africa/Accra'
export const PAYSTACK_CURRENCY = 'GHS'
export const MIN_SLOT_DURATION_MINUTES = 15
export const MAX_SLOT_DURATION_HOURS = 8
export const SLOT_PRICE_MIN_PESEWAS = 100
export const DEFAULT_SLOT_CAPACITY = 1

export type BookingSlotStatusType = BookingSlotStatus
export type BookingStatusType = BookingStatus
export type BookingPaymentStatusType = PaymentStatus

export const BOOKING_SLOT_STATUSES = {
  AVAILABLE: 'AVAILABLE' as BookingSlotStatus,
  FULLY_BOOKED: 'FULLY_BOOKED' as BookingSlotStatus,
  CANCELLED: 'CANCELLED' as BookingSlotStatus,
  PAST: 'PAST' as BookingSlotStatus,
}

export const BOOKING_STATUSES = {
  PENDING: 'PENDING' as BookingStatus,
  CONFIRMED: 'CONFIRMED' as BookingStatus,
  RESCHEDULED: 'RESCHEDULED' as BookingStatus,
  CANCELLED: 'CANCELLED' as BookingStatus,
  COMPLETED: 'COMPLETED' as BookingStatus,
  NO_SHOW: 'NO_SHOW' as BookingStatus,
  DISPUTED: 'DISPUTED' as BookingStatus,
  REFUNDED: 'REFUNDED' as BookingStatus,
}

export const DISPUTE_REASONS = [
  'SERVICE_NOT_DELIVERED',
  'POOR_QUALITY',
  'VENDOR_NO_SHOW',
  'WRONG_CHARGE',
  'OTHER',
] as const

export type DisputeReason = (typeof DISPUTE_REASONS)[number]

export const BOOKING_PAYMENT_STATUSES = {
  PENDING: 'PENDING' as PaymentStatus,
  PAID: 'PAID' as PaymentStatus,
  FAILED: 'FAILED' as PaymentStatus,
  CANCELLED: 'CANCELLED' as PaymentStatus,
  REFUNDED: 'REFUNDED' as PaymentStatus,
}

/**
 * Convert GHS amount to pesewas (integer) for Paystack API
 * Paystack expects amount in smallest currency unit (pesewas)
 */
export function ghsToPesewas(amount: Prisma.Decimal | number | string): number {
  const decimal = typeof amount === 'string' ? new Prisma.Decimal(amount) : amount instanceof Prisma.Decimal ? amount : new Prisma.Decimal(amount)
  return decimal.mul(100).toNumber()
}

/**
 * Convert pesewas to GHS Decimal for database storage
 */
export function pesewasToGhs(pesewas: number): Prisma.Decimal {
  return new Prisma.Decimal(pesewas).div(100)
}

/**
 * Convert Prisma.Decimal to number for display/API responses
 */
export function decimalToNumber(amount: Prisma.Decimal | number | string): number {
  if (typeof amount === 'number') return amount
  return new Prisma.Decimal(amount).toNumber()
}

export type SlotAvailability = {
  slotId: string
  serviceId: string
  startAt: Date
  endAt: Date
  capacity: number
  bookedCount: number
  availableCount: number
  price: Prisma.Decimal
  currency: string
  isAvailable: boolean
}

export type BookingWithDetails = Prisma.BookingGetPayload<{
  include: {
    slot: { include: { service: true } }
    service: true
    customer: { include: { profile: true } }
    vendor: { include: { profile: true } }
    store: true
    payments: true
  }
}>

export type CreateBookingInputInternal = {
  slotId: string
  customerId: string
  quantity?: number
  guestPhone?: string
  guestName?: string
  customerAddress?: string | null
  sourceProductId?: string | null
}

export type BookingPaymentInput = {
  bookingId: string
  amount: number // pesewas from API
  currency: string
  reference: string
  paystackRef?: string
  authorizationUrl?: string
}

export type CreateSlotInputInternal = {
  serviceId: string
  vendorId: string
  storeId: string
  startAt: Date
  endAt: Date
  capacity?: number
  price: Prisma.Decimal
  currency?: string
  recurrenceRule?: string
  recurrenceEndAt?: Date
}

export type BookingPaymentInputInternal = {
  bookingId: string
  amount: Prisma.Decimal
  currency: string
  reference: string
  paystackRef?: string
  authorizationUrl?: string
}
