import { computeRefund, paidNotRefunded, toDecimal, type RefundAction } from './policy'
import { PAYSTACK_REFUND_MANUAL_CHECK } from './payments'
import { Prisma } from '@prisma/client'

export type { RefundAction }

export type RefundOwedPayment = {
  id: string
  status: string
  amount: Prisma.Decimal | number | string
  refundedAmount: Prisma.Decimal | number | null | undefined
  paystackRefundRef: string | null | undefined
  reference: string
  paystackRef: string | null | undefined
}

export type RefundOwedBooking = {
  id: string
  status: string
  startAt: Date | string
  cancelledAt: Date | string | null
  noShowAt: Date | string | null
  cancellationReason: string | null
  policySnapshot: Prisma.JsonValue | null
  currency: string
  createdAt: Date
  service: { title: string } | null
  customer: {
    id: string
    email: string
    profile: { firstName: string | null; lastName: string | null }
  } | null
  vendor: {
    id: string
    email: string
    profile: { firstName: string | null; lastName: string | null }
  } | null
  store: { name: string } | null
  payments: RefundOwedPayment[]
  refundClaims: Array<{ progress: Prisma.JsonValue | null }>
  vendorPenalties: Array<{ type: string }>
}

export type OwedBooking = {
  bookingId: string
  status: string
  currency: string
  createdAt: string | Date
  startAt: Date | string
  serviceTitle: string
  customerName: string
  vendorName: string
  storeName: string
  owed: number // GHS, computed from the booking's policy snapshot, never the full deposit
  payable: number // GHS, paid and not yet refunded
  reserved: number // GHS, the amount still held in a timed-out reservation (manual check only)
  detection: string // how this booking was detected as still owed
  kind: 'cancel' | 'no-show' | 'incomplete' | 'manual-check'
  manualCheck: boolean
  paymentId: string | null // the manual-check payment (manual check only)
  reference: string | null // Paystack reference to verify manually (manual check only)
  reason: string // prefilled reason for the admin retry
}

function nameOf(user: { id: string; email: string; profile: { firstName: string | null; lastName: string | null } } | null): string {
  if (!user) return 'Unknown'
  const first = (user.profile?.firstName ?? '').trim()
  const last = (user.profile?.lastName ?? '').trim()
  const full = `${first} ${last}`.trim()
  return full || user.email
}

function claimIncomplete(booking: RefundOwedBooking): boolean {
  return booking.refundClaims?.some((claim) => {
    const progress = claim.progress ?? null
    if (!progress || typeof progress !== 'object' || Array.isArray(progress)) {
      return false
    }
    return (progress as { complete?: boolean }).complete === false
  }) ?? false
}

function manualCheckPayment(booking: RefundOwedBooking): RefundOwedPayment | undefined {
  return booking.payments?.find(
    (payment) => payment.status === 'PAID' && payment.paystackRefundRef === PAYSTACK_REFUND_MANUAL_CHECK
  )
}

/**
 * Compute the policy-owed refund for a booking without any status gating.
 * Owed = (policy % of the total originally paid) minus what was already
 * refunded or reserved, never below zero. The policy % comes from computeRefund
 * (which already accounts for travel fees and non-refundable parts) and is
 * applied to the total originally paid, not just the remaining payable.
 */
export function computePolicyOwed({
  payments,
  policySnapshot,
  startAt,
  action,
  now,
}: {
  payments: Array<{
    id: string
    status: string
    amount: Prisma.Decimal | number | string
    refundedAmount?: Prisma.Decimal | number | string | null
  }>
  policySnapshot: Prisma.JsonValue | null
  startAt: Date | string
  action: RefundAction
  now: Date
}): { owed: number; payable: number; refundPct: number } {
  const paidPayments = payments.filter((payment) => payment.status === 'PAID')
  const result = computeRefund(
    {
      id: '',
      storeId: '',
      startAt,
      policySnapshot,
      payments: paidPayments,
    },
    action,
    now
  )

  const totalPaid = paidPayments.reduce(
    (sum, payment) => sum.plus(toDecimal(payment.amount)),
    new Prisma.Decimal(0)
  )
  const alreadyRefunded = paidPayments.reduce(
    (sum, payment) =>
      sum.plus(payment.refundedAmount ? toDecimal(payment.refundedAmount) : new Prisma.Decimal(0)),
    new Prisma.Decimal(0)
  )
  const owed = Math.max(0, Number(totalPaid.mul(result.refundPct).div(100).minus(alreadyRefunded).toNumber()))
  const payable = Number(paidNotRefunded(paidPayments).toNumber())
  return { owed, payable, refundPct: result.refundPct }
}

/**
 * Decide whether the customer is still owed a refund for one booking, and
 * explain how that was detected. The amount owed always follows the booking's
 * policy snapshot (a percentage of what was paid and not yet refunded), never
 * the full deposit. Returns null when nothing is owed.
 *
 * A payment flagged for a manual check in Paystack is detected in ANY booking
 * status (not just PENDING / CANCELLED / NO_SHOW), because the reservation is
 * kept and never re-sent to Paystack - an admin must resolve it manually.
 */
export function detectOwed(booking: RefundOwedBooking, now: Date = new Date()): OwedBooking | null {
  const payments = booking.payments ?? []
  const paidPayments = payments.filter((payment) => payment.status === 'PAID')
  const payable = paidNotRefunded(paidPayments)
  const payableGhs = Number(payable.toNumber())

  const manual = manualCheckPayment(booking)
  const reference = manual ? (manual.reference ?? manual.paystackRef ?? null) : null
  const incomplete = claimIncomplete(booking)

  let action: RefundAction
  let detected: string

  if (manual) {
    // The reservation is kept and never re-sent to Paystack; it is owed
    // regardless of the booking's current status.
    action = 'VENDOR_CANCEL'
    detected = 'Payment flagged for manual check in Paystack – verify the reference before releasing funds'
  } else if (booking.status === 'CANCELLED') {
    const reason = (booking.cancellationReason ?? '').trim()
    if (reason.startsWith('Declined by vendor') || reason === 'Cancelled by vendor') {
      action = 'VENDOR_CANCEL'
      detected = 'Cancelled by the vendor – 100% of the payable amount is due under the cancellation policy'
    } else {
      action = 'CUSTOMER_CANCEL'
      detected = 'Cancelled by the customer – refund percentage under the cancellation policy applies to the payable amount'
    }
  } else if (booking.status === 'NO_SHOW') {
    const providerNoShow = booking.vendorPenalties?.some((penalty) => penalty.type === 'PROVIDER_NO_SHOW') ?? false
    action = providerNoShow ? 'PROVIDER_NO_SHOW' : 'CUSTOMER_NO_SHOW'
    detected = providerNoShow
      ? 'Provider no-show – 100% of the payable amount is due under the no-show policy'
      : 'Customer no-show – no-show refund percentage under the policy applies to the payable amount'
  } else if (booking.status === 'PENDING' && incomplete) {
    // A decline or a timed-out / webhook-interrupted refund was started but
    // never finished; the paid deposit (or its remaining part) is still owed.
    action = 'VENDOR_CANCEL'
    detected = 'Refund was started but never completed (decline, timeout or webhook) – the paid deposit is still owed'
  } else {
    return null
  }

  const refundAt = new Date(booking.cancelledAt ?? booking.noShowAt ?? now)
  const { owed } = computePolicyOwed({
    payments: paidPayments,
    policySnapshot: booking.policySnapshot,
    startAt: booking.startAt,
    action,
    now: refundAt,
  })

  const base: Omit<OwedBooking, 'reserved'> = {
    bookingId: booking.id,
    status: booking.status,
    currency: booking.currency,
    createdAt: booking.createdAt,
    startAt: booking.startAt,
    serviceTitle: booking.service?.title ?? '',
    customerName: nameOf(booking.customer),
    vendorName: nameOf(booking.vendor),
    storeName: booking.store?.name ?? '',
    owed,
    payable: payableGhs,
    detection: detected,
    kind: manual ? 'manual-check' : incomplete ? 'incomplete' : booking.status === 'NO_SHOW' ? 'no-show' : 'cancel',
    manualCheck: !!manual,
    paymentId: manual ? manual.id : null,
    reference,
    reason: `Admin retry refund: ${detected}`,
  }

  // A payment flagged for a manual check is listed in ANY booking status, even
  // when nothing is left to refund. A timed-out refund keeps its reservation,
  // so the reserved amount is shown and an admin must resolve it manually.
  if (manual) {
    const reserved = Number(toDecimal(manual.refundedAmount ?? 0).toNumber())
    return { ...base, reserved }
  }

  if (!Number.isFinite(owed) || owed <= 0) {
    return null
  }

  return base as OwedBooking
}

/**
 * Detect every booking on the page where the customer is still owed money.
 * Results are newest first.
 */
export function detectOwedBookings(bookings: RefundOwedBooking[], now?: Date): OwedBooking[] {
  return bookings
    .map((booking) => detectOwed(booking, now))
    .filter((entry): entry is OwedBooking => entry !== null)
    .sort((a, b) => b.owed - a.owed)
}
