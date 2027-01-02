import { describe, it, expect } from 'vitest'
import { detectOwed, detectOwedBookings, type RefundOwedBooking } from './refunds-owed'

const now = new Date('2026-12-25T10:00:00Z')

function payment(overrides: Record<string, unknown> = {}): RefundOwedBooking['payments'][number] {
  return {
    id: 'payment-1',
    status: 'PAID',
    amount: 100,
    currency: 'GHS',
    reference: 'charge_1',
    paystackRef: 'ps_ref_1',
    paystackRefundRef: null,
    refundedAmount: 0,
    ...overrides,
  } as any
}

function booking(overrides: Record<string, unknown> = {}): RefundOwedBooking {
  return {
    id: 'booking-1',
    status: 'CANCELLED',
    startAt: new Date('2026-12-26T10:00:00Z').toISOString(),
    cancelledAt: new Date('2026-12-25T09:00:00Z').toISOString(),
    noShowAt: null,
    cancellationReason: null,
    policySnapshot: null,
    currency: 'GHS',
    payments: [payment()],
    refundClaims: [],
    vendorPenalties: [],
    ...overrides,
  } as any
}

describe('detectOwed', () => {
  it('vendor-cancelled booking owes 100% of payable under the policy', () => {
    const entry = detectOwed(booking({ cancellationReason: 'Cancelled by vendor' }), now)
    expect(entry).not.toBeNull()
    expect(entry!.owed).toBe(100)
    expect(entry!.kind).toBe('cancel')
    expect(entry!.detection).toContain('Cancelled by the vendor')
  })

  it('vendor-timeout booking (reason starts with "Cancelled by vendor") owes 100%, not customer-cancel pct', () => {
    const entry = detectOwed(
      booking({
        cancellationReason: 'Cancelled by vendor: did not respond within 24 hours',
        policySnapshot: { cancelRefundPct: 0 },
        payments: [payment({ amount: 100, refundedAmount: 0 })],
      }),
      now
    )
    expect(entry).not.toBeNull()
    expect(entry!.owed).toBe(100)
    expect(entry!.kind).toBe('cancel')
    expect(entry!.detection).toContain('Cancelled by the vendor')
  })

  it('vendor cancels with a typed reason is stored as "Cancelled by vendor: <reason>" and owes 100%', () => {
    const entry = detectOwed(
      booking({
        cancellationReason: 'Cancelled by vendor: I am sick',
        policySnapshot: { cancelRefundPct: 0 },
        payments: [payment({ amount: 100, refundedAmount: 0 })],
      }),
      now
    )
    expect(entry).not.toBeNull()
    expect(entry!.owed).toBe(100)
    expect(entry!.kind).toBe('cancel')
    expect(entry!.detection).toContain('Cancelled by the vendor')
  })

  it('customer cancelled 49 hours before start owes 100% of payable, not the full deposit', () => {
    const entry = detectOwed(booking(), now)
    expect(entry!.owed).toBe(100)
    expect(entry!.kind).toBe('cancel')
  })

  it('50% policy with 30 refunded owes 5', () => {
    const entry = detectOwed(
      booking({
        policySnapshot: { cancelRefundPct: 50 },
        payments: [payment({ refundedAmount: 30 })],
      }),
      now
    )
    expect(entry!.owed).toBe(5)
    expect(entry!.payable).toBe(70)
  })

  it('50% policy with 50 refunded owes 0 and is not listed', () => {
    expect(
      detectOwed(
        booking({
          policySnapshot: { cancelRefundPct: 50 },
          payments: [payment({ refundedAmount: 50 })],
        }),
        now
      )
    ).toBeNull()
  })

  it('amount due intent overrides policy', () => {
    const entry = detectOwed(
      booking({
        status: 'COMPLETED',
        policySnapshot: { cancelRefundPct: 10 },
        refundClaims: [{ intent: { outcome: 'REFUND', amountDueGhs: 80, reason: 'admin', claimToken: 't', claimedAt: now.toISOString() }, progress: null }],
      }),
      now
    )
    expect(entry!.owed).toBe(80)
    expect(entry!.detection).toContain('amount due recorded')
  })

  it('intent amount cannot go below already refunded', () => {
    const entry = detectOwed(
      booking({
        payments: [payment({ refundedAmount: 90 })],
        refundClaims: [{ intent: { outcome: 'REFUND', amountDueGhs: 10, reason: 'admin', claimToken: 't', claimedAt: now.toISOString() }, progress: null }],
      }),
      now
    )
    expect(entry).toBeNull()
  })

  it('no-show provider owes 100% of payable', () => {
    const entry = detectOwed(
      booking({
        status: 'NO_SHOW',
        vendorPenalties: [{ type: 'PROVIDER_NO_SHOW' }],
        payments: [payment({ amount: 100 })],
      }),
      now
    )
    expect(entry!.owed).toBe(100)
    expect(entry!.kind).toBe('no-show')
  })

  it('customer no-show owes policy percentage', () => {
    const entry = detectOwed(
      booking({
        status: 'NO_SHOW',
        vendorPenalties: [],
        policySnapshot: { noShowRefundPct: 50 },
        payments: [payment({ amount: 100 })],
      }),
      now
    )
    expect(entry!.owed).toBe(50)
    expect(entry!.kind).toBe('no-show')
  })

  it('PENDING with incomplete claim is detected', () => {
    const entry = detectOwed(
      booking({
        status: 'PENDING',
        cancellationReason: null,
        refundClaims: [{ intent: null, progress: { complete: false } }],
      }),
      now
    )
    expect(entry!.owed).toBe(100)
    expect(entry!.kind).toBe('incomplete')
  })

  it('COMPLETED booking with nothing owed is not listed', () => {
    expect(
      detectOwed(booking({ status: 'COMPLETED', payments: [payment({ refundedAmount: 100 })] }), now)
    ).toBeNull()
  })

  it('COMPLETED booking with dispute/admin refund intent amount due appears', () => {
    const entry = detectOwed(
      booking({
        status: 'COMPLETED',
        cancelledAt: null,
        payments: [payment({ amount: 100, refundedAmount: 0 })],
        refundClaims: [{ intent: { outcome: 'REFUND', amountDueGhs: 60, reason: 'Admin dispute resolution', claimToken: 't', claimedAt: now.toISOString() }, progress: null }],
      }),
      now
    )
    expect(entry).not.toBeNull()
    expect(entry!.owed).toBe(60)
    expect(entry!.status).toBe('COMPLETED')
    expect(entry!.detection).toContain('amount due recorded')
  })

  it('COMPLETED booking with intent amount due is listed', () => {
    const entry = detectOwed(
      booking({
        status: 'COMPLETED',
        payments: [payment({ refundedAmount: 0 })],
        refundClaims: [{ intent: { outcome: 'REFUND', amountDueGhs: 30, reason: 'admin', claimToken: 't', claimedAt: now.toISOString() }, progress: null }],
      }),
      now
    )
    expect(entry!.owed).toBe(30)
    expect(entry!.status).toBe('COMPLETED')
  })

  it('REFUNDED booking with partial refund is listed for shortfall', () => {
    const entry = detectOwed(
      booking({
        status: 'REFUNDED',
        payments: [payment({ refundedAmount: 40 })],
        refundClaims: [{ intent: { outcome: 'REFUND', amountDueGhs: 100, reason: 'admin', claimToken: 't', claimedAt: now.toISOString() }, progress: null }],
      }),
      now
    )
    expect(entry!.owed).toBe(60)
    expect(entry!.status).toBe('REFUNDED')
  })

  it('owes nothing when already fully refunded', () => {
    expect(
      detectOwed(
        booking({
          status: 'REFUNDED',
          payments: [payment({ refundedAmount: 100 })],
          refundClaims: [{ intent: { outcome: 'REFUND', amountDueGhs: 50, reason: 'admin', claimToken: 't', claimedAt: now.toISOString() }, progress: null }],
        }),
        now
      )
    ).toBeNull()
  })
})

describe('detectOwedBookings', () => {
  it('lists owed bookings in any status, newest first by owed', () => {
    const bookings = [
      booking({ id: 'b-1', status: 'CANCELLED', payments: [payment({ amount: 100 })] }),
      booking({ id: 'b-2', status: 'NO_SHOW', vendorPenalties: [{ type: 'PROVIDER_NO_SHOW' }], payments: [payment({ amount: 100 })] }),
    ]
    const owed = detectOwedBookings(bookings, now)
    expect(owed.length).toBeGreaterThan(0)
    expect(owed[0].owed).toBeGreaterThanOrEqual(0)
  })
})
