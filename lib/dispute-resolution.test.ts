import { describe, it, expect } from 'vitest'
import {
  computePreview,
  createSubmitGuard,
  totalRemainingPesewas,
  toPesewas,
  pesewasToGhs,
  type DisputePayment,
} from '@/lib/dispute-resolution'

describe('dispute resolution lib (GHS amounts)', () => {
  it('converts pesewas to GHS', () => {
    expect(pesewasToGhs(10000)).toBe(100)
    expect(pesewasToGhs(10050)).toBe(100.5)
    expect(pesewasToGhs(0)).toBe(0)
  })

  it('rounds amounts to pesewas', () => {
    expect(toPesewas(100.55)).toBe(10055)
    expect(toPesewas(100)).toBe(10000)
  })

  it('computes remaining from paid payments net of refunds', () => {
    const payments: DisputePayment[] = [
      { id: 'p1', type: 'ONLINE', status: 'PAID', amount: 100, currency: 'GHS', reference: 'r1', paystackRef: 'ps1', refundedAmount: 30, paidAt: '2026-12-19T10:00:00Z' },
      { id: 'p2', type: 'ONLINE', status: 'PAID', amount: 50, currency: 'GHS', reference: 'r2', paystackRef: 'ps2', refundedAmount: 0, paidAt: '2026-12-19T10:00:00Z' },
      { id: 'p3', type: 'OFFLINE', status: 'REFUNDED', amount: 200, currency: 'GHS', reference: 'r3', paystackRef: null, refundedAmount: 0, paidAt: '2026-12-19T10:00:00Z' },
      { id: 'p4', type: 'ONLINE', status: 'PAID', amount: 40, currency: 'GHS', reference: 'r4', paystackRef: 'ps4', refundedAmount: 40, paidAt: '2026-12-19T10:00:00Z' },
    ]
    expect(totalRemainingPesewas(payments)).toBe((100 - 30) * 100 + (50 - 0) * 100 + (40 - 40) * 100)
  })

  it('CUSTOMER outcome refunds everything to customer, nothing left to vendor', () => {
    const result = computePreview({ outcome: 'CUSTOMER', totalRemainingPesewas: 100000 })
    expect(result.refundToCustomerPesewas).toBe(100000)
    expect(result.leftToVendorPesewas).toBe(0)
  })

  it('VENDOR outcome refunds nothing, everything left to vendor', () => {
    const result = computePreview({ outcome: 'VENDOR', totalRemainingPesewas: 100000 })
    expect(result.refundToCustomerPesewas).toBe(0)
    expect(result.leftToVendorPesewas).toBe(100000)
  })

  it('SPLIT with percent refunds that percent of remaining', () => {
    const result = computePreview({ outcome: 'SPLIT', percent: 50, totalRemainingPesewas: 100000 })
    expect(result.refundToCustomerPesewas).toBe(50000)
    expect(result.leftToVendorPesewas).toBe(50000)
  })

  it('SPLIT with amount caps at remaining', () => {
    const result = computePreview({ outcome: 'SPLIT', amount: 2000, totalRemainingPesewas: 100000 })
    expect(result.refundToCustomerPesewas).toBe(100000)
    expect(result.leftToVendorPesewas).toBe(0)
  })

  it('SPLIT percent is clamped so refunds never go negative or exceed remaining', () => {
    expect(computePreview({ outcome: 'SPLIT', percent: -10, totalRemainingPesewas: 100000 }).refundToCustomerPesewas).toBe(0)
    expect(computePreview({ outcome: 'SPLIT', percent: 150, totalRemainingPesewas: 100000 }).refundToCustomerPesewas).toBe(100000)
  })
})

describe('double-submit guard', () => {
  it('allows the first submit and blocks every subsequent submit until reset', () => {
    const guard = createSubmitGuard()
    expect(guard.trySubmit()).toBe(true)
    expect(guard.trySubmit()).toBe(false)
    expect(guard.trySubmit()).toBe(false)
    guard.reset()
    expect(guard.trySubmit()).toBe(true)
    expect(guard.trySubmit()).toBe(false)
  })
})
