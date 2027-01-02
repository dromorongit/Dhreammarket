import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import crypto from 'crypto'

const mockVerifyPaystackPayment = vi.fn()
const mockSettleBookingPayment = vi.fn()
const mockLogInfo = vi.fn()
const mockLogError = vi.fn()
const mockBookingPaymentFindUnique = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    bookingPayment: { findUnique: mockBookingPaymentFindUnique },
  }),
}))

vi.mock('@/lib/paystack', () => ({
  verifyPaystackPayment: mockVerifyPaystackPayment,
}))

vi.mock('./settle-payment', () => ({
  settleBookingPayment: mockSettleBookingPayment,
}))

vi.mock('@/lib/logger', () => ({
  logInfo: mockLogInfo,
  logError: mockLogError,
}))

beforeAll(() => {
  process.env.PAYSTACK_SECRET_KEY = 'test-secret'
})

function sign(body: string): string {
  const hmac = crypto.createHmac('sha512', 'test-secret')
  hmac.update(body)
  return hmac.digest('hex')
}

describe('payments-webhook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockBookingPaymentFindUnique.mockResolvedValue({ id: 'payment_1', reference: 'ref_1', paystackRef: null, status: 'PENDING' })
    mockVerifyPaystackPayment.mockResolvedValue({ status: true, data: { status: 'success', amount: 100000, currency: 'GHS' } })
    mockSettleBookingPayment.mockResolvedValue({
      settled: true,
      action: 'PAID_AND_CONFIRMED',
      booking: { id: 'booking_1', status: 'CONFIRMED' },
      payment: { id: 'payment_1', status: 'PAID', reference: 'ref_1', unapplied: false },
    })
  })

  it('rejects invalid signature', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')

    const res = await handleBookingWebhook('body', 'bad-sig', { event: 'charge.success', data: { reference: 'ref_1' } })
    expect(res.status).toBe(401)
    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })

  it('returns received for missing reference', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')
    const res = await handleBookingWebhook('body', sign('body'), { event: 'charge.success', data: {} })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.received).toBe(true)
    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
  })

  it('refund webhook only logs, changes nothing', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')

    const body = JSON.stringify({ event: 'refund.processed', data: { transaction_reference: 'ps_ref_1', amount: 50000, status: 'processed' } })
    const sig = sign(body)

    const res = await handleBookingWebhook(body, sig, {
      event: 'refund.processed',
      data: { transaction_reference: 'ps_ref_1', amount: 50000, status: 'processed' },
    })

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.received).toBe(true)
    expect(json.reconciled).toBe(0)

    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
    expect(mockLogInfo).toHaveBeenCalled()
  })

  it('refund.failed webhook only logs, changes nothing', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')

    const body = JSON.stringify({ event: 'refund.failed', data: { transaction_reference: 'ps_ref_1', amount: 50000, status: 'failed' } })
    const sig = sign(body)

    const res = await handleBookingWebhook(body, sig, {
      event: 'refund.failed',
      data: { transaction_reference: 'ps_ref_1', amount: 50000, status: 'failed' },
    })

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.received).toBe(true)
    expect(json.reconciled).toBe(0)

    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })

  it('charge.success webhook confirms payment normally', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')

    const body = JSON.stringify({ event: 'charge.success', data: { reference: 'ref_1', amount: 100000, currency: 'GHS', status: 'success' } })
    const sig = sign(body)

    const res = await handleBookingWebhook(body, sig, {
      event: 'charge.success',
      data: { reference: 'ref_1', amount: 100000, currency: 'GHS', status: 'success' },
    })

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.received).toBe(true)
    expect(json.bookingStatus).toBe('CONFIRMED')
    expect(mockVerifyPaystackPayment).toHaveBeenCalledWith('ref_1')
    expect(mockSettleBookingPayment).toHaveBeenCalledWith('ref_1', expect.objectContaining({ data: expect.objectContaining({ status: 'success' }) }))
  })

  it('returns 500 when Paystack verify fails (so webhook retries)', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')
    mockVerifyPaystackPayment.mockRejectedValue(new Error('Paystack down'))

    const body = JSON.stringify({ event: 'charge.success', data: { reference: 'ref_1' } })
    const res = await handleBookingWebhook(body, sign(body), {
      event: 'charge.success',
      data: { reference: 'ref_1' },
    })

    expect(res.status).toBe(500)
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })

  it('returns 500 when settlement fails (so webhook retries)', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')
    mockSettleBookingPayment.mockResolvedValue({ settled: false, action: 'UNCHANGED', error: 'db error' })

    const body = JSON.stringify({ event: 'charge.success', data: { reference: 'ref_1' } })
    const res = await handleBookingWebhook(body, sign(body), {
      event: 'charge.success',
      data: { reference: 'ref_1' },
    })

    expect(res.status).toBe(500)
  })

  it('returns 200 when reference is unknown', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')
    mockBookingPaymentFindUnique.mockResolvedValue(null)

    const body = JSON.stringify({ event: 'charge.success', data: { reference: 'ref_missing' } })
    const res = await handleBookingWebhook(body, sign(body), {
      event: 'charge.success',
      data: { reference: 'ref_missing' },
    })

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.received).toBe(true)
    expect(mockVerifyPaystackPayment).not.toHaveBeenCalled()
    expect(mockSettleBookingPayment).not.toHaveBeenCalled()
  })
})
