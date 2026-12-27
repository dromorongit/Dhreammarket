import { describe, it, expect } from 'vitest'
import { detectOwed, detectOwedBookings, type RefundOwedBooking } from './refunds-owed'
import { PAYSTACK_REFUND_MANUAL_CHECK } from './payments'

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
    expect(entry!.manualCheck).toBe(false)
  })

  it('customer cancelled 49 hours before start owes 100% of payable, not the full deposit', () => {
    const entry = detectOwed(booking(), now)
    expect(entry!.owed).toBe(100)
    expect(entry!.payable).toBe(100)
  })

  it('customer cancelled inside the late-cancellation window owes 0 and is not listed', () => {
    const late = booking({
      cancelledAt: new Date('2026-12-25T09:30:00Z').toISOString(),
      startAt: new Date('2026-12-25T11:00:00Z').toISOString(),
    })
    expect(detectOwed(late, now)).toBeNull()
  })

  it('declined by vendor owes 100% of the paid deposit remaining', () => {
    const entry = detectOwed(
      booking({ status: 'CANCELLED', cancellationReason: 'Declined by vendor: changed mind' }),
      now
    )
    expect(entry!.owed).toBe(100)
    expect(entry!.detection).toContain('Cancelled by the vendor')
  })

  it('partially refunded booking owes only the remaining payable', () => {
    const entry = detectOwed(
      booking({ cancellationReason: 'Cancelled by vendor', payments: [payment({ refundedAmount: 40 })] }),
      now
    )
    expect(entry!.owed).toBe(60)
    expect(entry!.payable).toBe(60)
  })

  it('50% policy with nothing refunded owes half of the total paid', () => {
    const entry = detectOwed(
      booking({
        policySnapshot: { cancelRefundPct: 50 },
        payments: [payment({ refundedAmount: 0 })],
      }),
      now
    )
    expect(entry!.owed).toBe(50)
    expect(entry!.payable).toBe(100)
  })

  it('50% policy with 30 refunded owes 20, not 35', () => {
    const entry = detectOwed(
      booking({
        policySnapshot: { cancelRefundPct: 50 },
        payments: [payment({ refundedAmount: 30 })],
      }),
      now
    )
    expect(entry!.owed).toBe(20)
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
    expect(
      detectOwedBookings([
        booking({
          id: 'booking-owed-zero',
          policySnapshot: { cancelRefundPct: 50 },
          payments: [payment({ refundedAmount: 50 })],
        }),
      ])
    ).toEqual([])
  })

  it('provider no-show owes 100% of payable under the no-show policy', () => {
    const entry = detectOwed(
      booking({
        status: 'NO_SHOW',
        noShowAt: new Date('2026-12-25T10:30:00Z').toISOString(),
        vendorPenalties: [{ type: 'PROVIDER_NO_SHOW' }],
      }),
      now
    )
    expect(entry!.owed).toBe(100)
    expect(entry!.kind).toBe('no-show')
    expect(entry!.detection).toContain('Provider no-show')
  })

  it('customer no-show defaults to 0% and is not listed', () => {
    const entry = detectOwed(
      booking({ status: 'NO_SHOW', noShowAt: new Date('2026-12-25T10:30:00Z').toISOString() }),
      now
    )
    expect(entry).toBeNull()
  })

  it('pending booking with an incomplete refund claim owes the remaining payable', () => {
    const entry = detectOwed(
      booking({
        status: 'PENDING',
        refundClaims: [{ progress: { refunds: [], refundLeft: 10000, complete: false } }],
      }),
      now
    )
    expect(entry!.owed).toBe(100)
    expect(entry!.kind).toBe('incomplete')
    expect(entry!.detection).toContain('never completed')
  })

  it('payment marked for manual check is detected, keeps its reference and is never retried', () => {
    const entry = detectOwed(
      booking({
        payments: [payment({ paystackRefundRef: PAYSTACK_REFUND_MANUAL_CHECK, reference: 'ps_charge_1' })],
      }),
      now
    )
    expect(entry!.manualCheck).toBe(true)
    expect(entry!.kind).toBe('manual-check')
    expect(entry!.reference).toBe('ps_charge_1')
    expect(entry!.owed).toBe(100)
  })

  it('manual check payment is detected in ANY booking status, not just PENDING / CANCELLED / NO_SHOW', () => {
    const entry = detectOwed(
      booking({
        status: 'COMPLETED',
        payments: [payment({ paystackRefundRef: PAYSTACK_REFUND_MANUAL_CHECK, reference: 'ps_charge_2', refundedAmount: 30 })],
      }),
      now
    )
    expect(entry).not.toBeNull()
    expect(entry!.kind).toBe('manual-check')
    expect(entry!.manualCheck).toBe(true)
    expect(entry!.owed).toBe(70)
    expect(entry!.payable).toBe(70)
  })

  it('manual check payment with nothing left to refund is still listed with the reserved amount', () => {
    const entry = detectOwed(
      booking({
        status: 'REFUNDED',
        payments: [payment({ paystackRefundRef: PAYSTACK_REFUND_MANUAL_CHECK, refundedAmount: 100 })],
      }),
      now
    )
    expect(entry).not.toBeNull()
    expect(entry!.manualCheck).toBe(true)
    expect(entry!.kind).toBe('manual-check')
    expect(entry!.owed).toBe(0)
    expect(entry!.payable).toBe(0)
    expect(entry!.reserved).toBe(100)
    expect(entry!.reference).toBe('charge_1')
  })

  it('booking with nothing owed returns null', () => {
    expect(detectOwed(booking({ payments: [payment({ status: 'FAILED' })] }), now)).toBeNull()
    expect(detectOwed(booking({ status: 'REFUNDED' }), now)).toBeNull()
  })
})

describe('detectOwedBookings', () => {
  it('returns newest-first list with only owed bookings', () => {
    const list = detectOwedBookings([
      booking({ id: 'booking-a', status: 'NO_SHOW', vendorPenalties: [{ type: 'PROVIDER_NO_SHOW' }] }),
      booking({ id: 'booking-b', status: 'REFUNDED' }),
      booking({ id: 'booking-c', status: 'CANCELLED', cancellationReason: 'Declined by vendor: x', payments: [payment({ amount: 200 })] }),
    ])
    expect(list.map((e) => e.bookingId)).toEqual(['booking-c', 'booking-a'])
    expect(list.map((e) => e.owed)).toEqual([200, 100])
    expect(list.every((e) => e.owed > 0)).toBe(true)
  })
})
