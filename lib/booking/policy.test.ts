import { describe, it, expect } from 'vitest'
import { Prisma } from '@prisma/client'
import {
  computeRefund,
  getPolicyFields,
  paidNotRefunded,
  DEFAULT_POLICY,
  type PolicyFields,
  type RefundAction,
} from './policy'

const START = new Date('2026-01-20T10:00:00.000Z')

function makeBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking_1',
    storeId: 'store_1',
    startAt: START,
    policySnapshot: null,
    payments: [],
    rescheduleCount: undefined,
    ...overrides,
  } as any
}

function payment(amount: string, status = 'PAID', refundedAmount = '0') {
  return { id: 'payment_1', status, amount: new Prisma.Decimal(amount), refundedAmount: new Prisma.Decimal(refundedAmount) }
}

describe('getPolicyFields falls back to global defaults', () => {
  it('returns defaults when snapshot is null', () => {
    expect(getPolicyFields(null)).toEqual(DEFAULT_POLICY)
  })

  it('uses snapshot values when present', () => {
    const fields = getPolicyFields({ cancelWindowHours: 48, noShowRefundPct: 10 })
    expect(fields.cancelWindowHours).toBe(48)
    expect(fields.noShowRefundPct).toBe(10)
  })

  it('falls back to defaults for missing snapshot fields', () => {
    const fields = getPolicyFields({ cancelWindowHours: 48 })
    expect(fields.cancelWindowHours).toBe(48)
    expect(fields.cancelRefundPct).toBe(DEFAULT_POLICY.cancelRefundPct)
    expect(fields.lateCancelWindowHours).toBe(DEFAULT_POLICY.lateCancelWindowHours)
    expect(fields.rescheduleWindowHours).toBe(DEFAULT_POLICY.rescheduleWindowHours)
  })

  it('ignores non-numeric snapshot fields', () => {
    const fields = getPolicyFields({ cancelWindowHours: 'not-a-number' as any })
    expect(fields.cancelWindowHours).toBe(DEFAULT_POLICY.cancelWindowHours)
  })
})

describe('paidNotRefunded', () => {
  it('sums paid payments minus already-refunded amounts', () => {
    const total = paidNotRefunded([
      payment('100.00', 'PAID', '30.00'),
      payment('50.00', 'PAID', '0'),
      payment('20.00', 'FAILED', '0'),
      payment('10.00', 'PENDING', '0'),
    ])
    expect(total.toString()).toBe('120')
  })

  it('returns zero when nothing is payable', () => {
    expect(paidNotRefunded([]).isZero()).toBe(true)
    expect(paidNotRefunded([payment('100.00', 'PAID', '100.00')]).isZero()).toBe(true)
  })
})

const policyTable = [
  {
    name: 'customer cancel at or beyond cancel window',
    action: 'CUSTOMER_CANCEL' as RefundAction,
    hoursBeforeStart: 25,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: DEFAULT_POLICY.cancelRefundPct,
    expectedAmount: '100',
    penalty: undefined,
    rescheduleAllowed: undefined,
  },
  {
    name: 'customer cancel exactly at cancel window edge',
    action: 'CUSTOMER_CANCEL' as RefundAction,
    hoursBeforeStart: DEFAULT_POLICY.cancelWindowHours,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: DEFAULT_POLICY.cancelRefundPct,
    expectedAmount: '100',
    penalty: undefined,
    rescheduleAllowed: undefined,
  },
  {
    name: 'customer cancel exactly at late cancel window edge',
    action: 'CUSTOMER_CANCEL' as RefundAction,
    hoursBeforeStart: DEFAULT_POLICY.lateCancelWindowHours,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: DEFAULT_POLICY.lateCancelRefundPct,
    expectedAmount: '50',
    penalty: undefined,
    rescheduleAllowed: undefined,
  },
  {
    name: 'customer cancel inside late cancel window',
    action: 'CUSTOMER_CANCEL' as RefundAction,
    hoursBeforeStart: 1,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: 0,
    expectedAmount: '0',
    penalty: undefined,
    rescheduleAllowed: undefined,
  },
  {
    name: 'customer cancel at start time',
    action: 'CUSTOMER_CANCEL' as RefundAction,
    hoursBeforeStart: 0,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: 0,
    expectedAmount: '0',
    penalty: undefined,
    rescheduleAllowed: undefined,
  },
  {
    name: 'customer cancel after start',
    action: 'CUSTOMER_CANCEL' as RefundAction,
    hoursBeforeStart: -1,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: 0,
    expectedAmount: '0',
    penalty: undefined,
    rescheduleAllowed: undefined,
  },
  {
    name: 'vendor cancel refunds 100 percent and records penalty',
    action: 'VENDOR_CANCEL' as RefundAction,
    hoursBeforeStart: 1,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: 100,
    expectedAmount: '100',
    penalty: { type: 'VENDOR_CANCEL', note: expect.stringContaining('Vendor cancelled booking booking_1') },
    rescheduleAllowed: undefined,
  },
  {
    name: 'vendor cancel refunds 100 percent even after start',
    action: 'VENDOR_CANCEL' as RefundAction,
    hoursBeforeStart: -3,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: 100,
    expectedAmount: '100',
    penalty: { type: 'VENDOR_CANCEL' },
    rescheduleAllowed: undefined,
  },
  {
    name: 'customer no-show default refunds zero',
    action: 'CUSTOMER_NO_SHOW' as RefundAction,
    hoursBeforeStart: -1,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: DEFAULT_POLICY.noShowRefundPct,
    expectedAmount: '0',
    penalty: undefined,
    rescheduleAllowed: undefined,
  },
  {
    name: 'customer no-show uses snapshot pct',
    action: 'CUSTOMER_NO_SHOW' as RefundAction,
    hoursBeforeStart: -1,
    policy: { noShowRefundPct: 30 },
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: 30,
    expectedAmount: '30',
    penalty: undefined,
    rescheduleAllowed: undefined,
  },
  {
    name: 'provider no-show refunds 100 percent and records penalty',
    action: 'PROVIDER_NO_SHOW' as RefundAction,
    hoursBeforeStart: -1,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: DEFAULT_POLICY.providerNoShowRefundPct,
    expectedAmount: '100',
    penalty: { type: 'PROVIDER_NO_SHOW' },
    rescheduleAllowed: undefined,
  },
  {
    name: 'provider no-show uses snapshot pct',
    action: 'PROVIDER_NO_SHOW' as RefundAction,
    hoursBeforeStart: -1,
    policy: { providerNoShowRefundPct: 80 },
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: 80,
    expectedAmount: '80',
    penalty: { type: 'PROVIDER_NO_SHOW' },
    rescheduleAllowed: undefined,
  },
  {
    name: 'reschedule allowed exactly at reschedule window edge',
    action: 'RESCHEDULE' as RefundAction,
    hoursBeforeStart: DEFAULT_POLICY.rescheduleWindowHours,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: 0,
    expectedPct: 0,
    expectedAmount: '0',
    penalty: undefined,
    rescheduleAllowed: true,
  },
  {
    name: 'reschedule denied inside reschedule window',
    action: 'RESCHEDULE' as RefundAction,
    hoursBeforeStart: DEFAULT_POLICY.rescheduleWindowHours - 1,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: 0,
    expectedPct: 0,
    expectedAmount: '0',
    penalty: undefined,
    rescheduleAllowed: false,
  },
  {
    name: 'reschedule denied at max reschedules',
    action: 'RESCHEDULE' as RefundAction,
    hoursBeforeStart: 48,
    policy: {},
    payments: [payment('100.00')],
    rescheduleCount: 2,
    expectedPct: 0,
    expectedAmount: '0',
    penalty: undefined,
    rescheduleAllowed: false,
  },
  {
    name: 'reschedule allowed under max reschedules',
    action: 'RESCHEDULE' as RefundAction,
    hoursBeforeStart: 48,
    policy: { rescheduleWindowHours: 24 },
    payments: [payment('100.00')],
    rescheduleCount: 1,
    expectedPct: 0,
    expectedAmount: '0',
    penalty: undefined,
    rescheduleAllowed: true,
  },
  {
    name: 'snapshot override wins over default',
    action: 'CUSTOMER_CANCEL' as RefundAction,
    hoursBeforeStart: 30,
    policy: { cancelWindowHours: 48, cancelRefundPct: 90 },
    payments: [payment('100.00')],
    rescheduleCount: undefined,
    expectedPct: 50,
    expectedAmount: '50',
    penalty: undefined,
    rescheduleAllowed: undefined,
  },
] as const

describe.each(policyTable)('computeRefund: $name', (row) => {
  it('computes the expected refund percentage and amount', () => {
    const booking = makeBooking({
      hoursBeforeStart: undefined,
      startAt: new Date(START.getTime() + (row.hoursBeforeStart ?? 0) * 60 * 60 * 1000),
      policySnapshot: row.policy ?? null,
      payments: row.payments,
      rescheduleCount: row.rescheduleCount,
    })

    const result = computeRefund(booking, row.action, new Date(START.getTime()))

    expect(result.action).toBe(row.action)
    expect(result.refundPct).toBe(row.expectedPct)
    expect(result.refundAmount.toString()).toBe(row.expectedAmount)
    expect(result.payable.toString()).toBe('100')
    expect(result.refundAmount.lessThanOrEqualTo(result.payable)).toBe(true)

    if (row.penalty) {
      expect(result.penalty).toMatchObject({ type: row.penalty.type })
      if (row.penalty.note) expect(result.penalty.note).toEqual(row.penalty.note)
    } else {
      expect(result.penalty).toBeUndefined()
    }

    if (row.rescheduleAllowed !== undefined) {
      expect(result.reschedule).toBeDefined()
      expect(result.reschedule!.allowed).toBe(row.rescheduleAllowed)
      expect(result.reschedule!.maxReschedules).toBe(2)
      expect(result.reschedule!.currentReschedules).toBe(row.rescheduleCount ?? 0)
      if (!row.rescheduleAllowed) expect(result.reschedule!.reason).toBeDefined()
    } else {
      expect(result.reschedule).toBeUndefined()
    }
  })
})

describe('computeRefund never refunds more than paid and not yet refunded', () => {
  it('caps vendor cancel refund at payable after a partial refund', () => {
    const booking = makeBooking({
      startAt: new Date(START.getTime() + 60 * 60 * 1000),
      payments: [payment('100.00', 'PAID', '40.00')],
    })

    const result = computeRefund(booking, 'VENDOR_CANCEL', new Date(START.getTime()))
    expect(result.payable.toString()).toBe('60')
    expect(result.refundAmount.toString()).toBe('60')
    expect(result.refundAmount.lessThanOrEqualTo(result.payable)).toBe(true)
  })

  it('caps late cancel pct at payable', () => {
    const booking = makeBooking({
      startAt: new Date(START.getTime() + 10 * 60 * 60 * 1000),
      payments: [payment('200.00', 'PAID', '150.00')],
    })

    const result = computeRefund(booking, 'CUSTOMER_CANCEL', new Date(START.getTime()))
    expect(result.payable.toString()).toBe('50')
    expect(result.refundAmount.toString()).toBe('25') // 50% of 50
    expect(result.refundAmount.lessThanOrEqualTo(result.payable)).toBe(true)
  })

  it('refunds zero when fully refunded already', () => {
    const booking = makeBooking({
      startAt: new Date(START.getTime() - 60 * 60 * 1000),
      payments: [payment('100.00', 'PAID', '100.00')],
    })

    const result = computeRefund(booking, 'VENDOR_CANCEL', new Date(START.getTime()))
    expect(result.payable.isZero()).toBe(true)
    expect(result.refundAmount.isZero()).toBe(true)
  })

  it('ignores non-paid payments', () => {
    const booking = makeBooking({
      startAt: new Date(START.getTime() - 60 * 60 * 1000),
      payments: [payment('100.00', 'FAILED'), payment('100.00', 'PENDING'), payment('50.00', 'PAID')],
    })

    const result = computeRefund(booking, 'VENDOR_CANCEL', new Date(START.getTime()))
    expect(result.payable.toString()).toBe('50')
    expect(result.refundAmount.toString()).toBe('50')
  })
})
