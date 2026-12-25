import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  paymentFindUnique: vi.fn(),
  paymentFindFirst: vi.fn(),
  paymentUpdate: vi.fn(),
  bookingUpdate: vi.fn(),
  bookingSlotUpdate: vi.fn(),
  createPaystackRefund: vi.fn(),
  createNotification: vi.fn(),
  txQueryRaw: vi.fn(),
  txExecuteRaw: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    bookingPayment: {
      findUnique: mocks.paymentFindUnique,
      update: mocks.paymentUpdate,
    },
    $transaction: async (fn: any) => fn({
      $queryRaw: mocks.txQueryRaw,
      $executeRaw: mocks.txExecuteRaw,
    }),
  }),
}))

vi.mock('@/lib/paystack', () => ({
  createPaystackRefund: mocks.createPaystackRefund,
  verifyPaystackPayment: vi.fn(),
}))

vi.mock('@/lib/notifications', () => ({ createNotification: mocks.createNotification }))
vi.mock('@/lib/logger', () => ({ logInfo: vi.fn(), logError: vi.fn() }))

import { refundBookingPayment } from '@/lib/booking/payments'

const basePayment = {
  id: 'pay_1',
  bookingId: 'book_1',
  amount: { toString: () => '100.00', equals: (o: any) => String(o) === '100', gt: (o: any) => 100 > Number(o.toString()), sub: (o: any) => ({ toString: () => String(100 - Number(o.toString())), gt: (x: any) => (100 - Number(o.toString())) > Number(x.toString()) }), gte: () => true, add: () => ({ toString: () => '100.00', gte: () => true }) },
  currency: 'GHS',
  status: 'PAID',
  reference: 'ref_1',
  paystackRef: 'ps_ref_1',
  refundedAmount: { toString: () => '0', gt: () => false, sub: () => ({ toString: () => '0' }), add: () => ({ toString: () => '100.00', gte: () => true }) },
  booking: { customerId: 'cust_1', slot: { service: { title: 'Svc' } } },
}

describe('refundBookingPayment concurrency/guards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.paymentFindUnique.mockResolvedValue(basePayment)
    mocks.createPaystackRefund.mockResolvedValue({ success: true, refund: { reference: 'rf_1' } })
    mocks.paymentUpdate.mockResolvedValue({})
    mocks.createNotification.mockResolvedValue(undefined)
  })

  it('reserves amount before calling Paystack and only one of two concurrent calls reaches Paystack', async () => {
    let reserveCalls = 0
    mocks.txQueryRaw.mockImplementation(async () => {
      reserveCalls += 1
      // first caller wins the conditional reserve
      return reserveCalls === 1 ? [{ id: 'pay_1' }] : []
    })

    const [a, b] = await Promise.all([
      refundBookingPayment('pay_1', 10000, 'test'),
      refundBookingPayment('pay_1', 10000, 'test'),
    ])

    const successes = [a, b].filter(r => r.success).length
    const failures = [a, b].filter(r => !r.success)
    expect(successes).toBe(1)
    expect(failures.length).toBe(1)
    expect(failures[0].error).toMatch(/remaining refundable amount|not in paid status|Payment not found|Refund amount exceeds/)
    expect(mocks.createPaystackRefund).toHaveBeenCalledTimes(1)
    // reserve attempted for both
    expect(mocks.txQueryRaw).toHaveBeenCalledTimes(2)
  })

  it('rolls back reserved amount when Paystack fails', async () => {
    mocks.txQueryRaw.mockResolvedValue([{ id: 'pay_1' }])
    mocks.txExecuteRaw.mockResolvedValue(1)
    mocks.createPaystackRefund.mockResolvedValue({ success: false, error: { code: 'API_ERROR', messageSource: 'PAYSTACK', message: 'gateway down', httpStatus: 400 } })

    const res = await refundBookingPayment('pay_1', 10000, 'test')

    expect(res.success).toBe(false)
    expect(res.error).toContain('gateway down')
    expect(mocks.txExecuteRaw).toHaveBeenCalledTimes(1)
  })
})
