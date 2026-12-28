import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import crypto from 'crypto'

const mockBookingPaymentFindUnique = vi.fn()
const mockBookingPaymentUpdate = vi.fn()
const mockBookingFindUnique = vi.fn()
const mockBookingUpdate = vi.fn()
const mockCreateNotification = vi.fn()
const mockVerifyPaystackPayment = vi.fn()
const mockLogInfo = vi.fn()
const mockLogError = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    bookingPayment: { findUnique: mockBookingPaymentFindUnique, update: mockBookingPaymentUpdate },
    booking: { findUnique: mockBookingFindUnique, update: mockBookingUpdate },
  }),
}))

vi.mock('@/lib/paystack', () => ({
  verifyPaystackPayment: mockVerifyPaystackPayment,
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: mockCreateNotification,
}))

vi.mock('@/lib/logger', () => ({
  logInfo: mockLogInfo,
  logError: mockLogError,
}))

vi.mock('@/lib/feature-flags', () => ({
  getVendorResponseHours: vi.fn(() => 12),
}))

beforeAll(() => {
  process.env.PAYSTACK_SECRET_KEY = 'test-secret'
})

function sign(body: string): string {
  const hmac = crypto.createHmac('sha512', 'test-secret')
  hmac.update(body)
  return hmac.digest('hex')
}

function createMockPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'payment_1',
    reference: 'ref_1',
    status: 'PAID',
    amount: new (require('@prisma/client').Prisma.Decimal)('1000'),
    currency: 'GHS',
    paystackRef: 'ps_ref_1',
    refundedAmount: new (require('@prisma/client').Prisma.Decimal)('0'),
    bookingId: 'booking_1',
    booking: {
      id: 'booking_1',
      customerId: 'customer_1',
      vendorId: 'vendor_1',
      slot: { service: { title: 'Test Service' } },
    },
    ...overrides,
  } as any
}

describe('payments-webhook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockVerifyPaystackPayment.mockResolvedValue({ data: { status: 'success', amount: 100000, currency: 'GHS' } })
    mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment())
    mockBookingFindUnique.mockResolvedValue(createMockPayment().booking)
    mockBookingUpdate.mockResolvedValue({})
  })

  it('rejects invalid signature', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')
    mockVerifyPaystackPayment.mockReturnValue(false)

    const res = await handleBookingWebhook('body', 'bad-sig', { event: 'charge.success', data: { reference: 'ref_1' } })
    expect(res.status).toBe(401)
  })

  it('returns received for missing reference', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')
    const res = await handleBookingWebhook('body', sign('body'), { event: 'charge.success', data: {} })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.received).toBe(true)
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

    expect(mockBookingPaymentUpdate).not.toHaveBeenCalled()
    expect(mockBookingUpdate).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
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

    expect(mockBookingPaymentUpdate).not.toHaveBeenCalled()
    expect(mockBookingUpdate).not.toHaveBeenCalled()
  })

  it('charge.success webhook confirms payment normally', async () => {
    const { handleBookingWebhook } = await import('./payments-webhook')

    const body = JSON.stringify({ event: 'charge.success', data: { reference: 'ref_1', amount: 100000, currency: 'GHS', status: 'success' } })
    const sig = sign(body)

    mockBookingPaymentFindUnique.mockResolvedValueOnce(createMockPayment({ status: 'PENDING' }))

    const res = await handleBookingWebhook(body, sig, {
      event: 'charge.success',
      data: { reference: 'ref_1', amount: 100000, currency: 'GHS', status: 'success' },
    })

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.received).toBe(true)
    expect(json.bookingStatus).toBe('CONFIRMED')
  })
})
