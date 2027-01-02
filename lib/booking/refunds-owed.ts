import { computeRefund, getPolicyFields, hoursBeforeStart, paidNotRefunded, toDecimal, type RefundAction } from './policy'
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
  unapplied?: boolean | null | undefined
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
  refundClaims: Array<{ intent: Prisma.JsonValue | null; progress: Prisma.JsonValue | null }>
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
  owed: number // GHS, amount due (intent overrides policy)
  payable: number // GHS, paid and not yet refunded
  detection: string // how this booking was detected as still owed
  kind: 'cancel' | 'no-show' | 'incomplete'
  reason: string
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

/**
 * Compute the policy-owed refund for a booking without any status gating.
 * Owed = (policy % of the total originally paid) minus what was already
 * refunded, never below zero. The policy % comes from computeRefund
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
    refundedAmount?: Prisma.Decimal | number | null | undefined
    unapplied?: boolean | null | undefined
  }>
  policySnapshot: Prisma.JsonValue | null
  startAt: Date | string
  action: RefundAction
  now: Date
}): { owed: number; payable: number; refundPct: number } {
  const paidPayments = payments.filter((payment) => payment.status === 'PAID')
  const policy = getPolicyFields(policySnapshot)
  const hours = hoursBeforeStart({ startAt } as any, now)
  const payable = paidNotRefunded(payments)

  let refundPct = 0
  switch (action) {
    case 'CUSTOMER_CANCEL':
      if (hours >= policy.cancelWindowHours) {
        refundPct = policy.cancelRefundPct
      } else if (hours >= policy.lateCancelWindowHours) {
        refundPct = policy.lateCancelRefundPct
      }
      break
    case 'VENDOR_CANCEL':
      refundPct = 100
      break
    case 'CUSTOMER_NO_SHOW':
      refundPct = policy.noShowRefundPct
      break
    case 'PROVIDER_NO_SHOW':
      refundPct = policy.providerNoShowRefundPct
      break
  }

  const owed = Math.max(0, Number(payable.mul(refundPct).div(100).toNumber()))
  return { owed, payable: Number(payable.toNumber()), refundPct }
}

/**
 * Decide whether the customer is still owed a refund for one booking, and
 * explain how that was detected. The amount owed always follows the booking's
 * policy snapshot (a percentage of what was paid and not yet refunded), unless
 * a dispute or admin figure in the claim intent overrides it. The amount can
 * never go below what's already refunded. Returns null when nothing is owed.
 *
 * Listed in any booking status: a booking with an unpaid amount due appears
 * regardless of whether it is CANCELLED, NO_SHOW, PENDING, DISPUTED,
 * COMPLETED or REFUNDED (partially).
 */
export function detectOwed(booking: RefundOwedBooking, now: Date = new Date()): OwedBooking | null {
  const payments = booking.payments ?? []
  const paidPayments = payments.filter((payment) => payment.status === 'PAID')
  const payable = paidNotRefunded(paidPayments)
  const payableGhs = Number(payable.toNumber())

  const incomplete = claimIncomplete(booking)

  // Amount due is the total target: a dispute or admin figure in the claim
  // intent overrides the policy computation. Can't go below what's already
  // refunded.
  let policyOwed = 0
  let action: RefundAction | null = null
  let detected = ''

  const intentAmountDueGhs = booking.refundClaims?.[0]?.intent
    ? typeof booking.refundClaims[0].intent === 'object' && booking.refundClaims[0].intent !== null && !Array.isArray(booking.refundClaims[0].intent)
      && typeof (booking.refundClaims[0].intent as { amountDueGhs?: number }).amountDueGhs === 'number'
      ? (booking.refundClaims[0].intent as { amountDueGhs: number }).amountDueGhs
      : 0
    : 0

  const alreadyRefundedGhs = paidPayments.reduce(
    (sum, payment) => sum + (payment.unapplied ? 0 : Number(payment.refundedAmount ?? 0)),
    0
  )

  if (booking.status === 'CANCELLED') {
    const reason = (booking.cancellationReason ?? '').trim()
    if (reason.startsWith('Declined by vendor') || reason.startsWith('Cancelled by vendor')) {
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
    action = 'VENDOR_CANCEL'
    detected = 'Refund was started but never completed (decline, timeout or webhook) – the paid deposit is still owed'
  } else if (intentAmountDueGhs > 0) {
    // A refund claim intent exists with an amount due, regardless of status.
    action = 'VENDOR_CANCEL'
    detected = 'Refund amount due recorded in claim intent'
  }

  if (action) {
    const refundAt = new Date(booking.cancelledAt ?? booking.noShowAt ?? now)
    const { owed: policyOwedNum } = computePolicyOwed({
      payments: paidPayments,
      policySnapshot: booking.policySnapshot,
      startAt: booking.startAt,
      action,
      now: refundAt,
    })
    policyOwed = policyOwedNum
  }

  // Amount due is the total target: a dispute or admin figure in the claim
  // intent overrides the policy computation. It can't go below what's already
  // refunded. Owed = amountDue - alreadyRefunded.
  let amountDue = Math.max(0, intentAmountDueGhs || policyOwed)
  amountDue = Math.max(amountDue, alreadyRefundedGhs)
  const owed = Math.max(0, amountDue - alreadyRefundedGhs)

  if (!Number.isFinite(owed) || owed <= 0) {
    return null
  }

  return {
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
    detection: detected || 'Amount due recorded in refund claim intent',
    kind: incomplete ? 'incomplete' : booking.status === 'NO_SHOW' ? 'no-show' : 'cancel',
    reason: `Admin retry refund: ${detected || 'amount due recorded'}`,
  }
}

/**
 * Detect every booking where the customer is still owed money.
 * Results are newest first.
 */
export function detectOwedBookings(bookings: RefundOwedBooking[], now?: Date): OwedBooking[] {
  return bookings
    .map((booking) => detectOwed(booking, now))
    .filter((entry): entry is OwedBooking => entry !== null)
    .sort((a, b) => b.owed - a.owed)
}
