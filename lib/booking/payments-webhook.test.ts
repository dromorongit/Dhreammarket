import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'

const mockBookingPaymentFindUnique = vi.fn()
const mockBookingPaymentFindFirst = vi.fn()
const mockBookingPaymentUpdate = vi.fn()
const mockBookingFindUnique = vi.fn()
const mockBookingUpdate = vi.fn()
const mockBookingUpdateMany = vi.fn()
const mockBookingSlotUpdate = vi.fn()
const mockBookingSlotFindUnique = vi.fn()
const mockCreateNotification = vi.fn()
const mockVerifyPaystackPayment = vi.fn()
const mockListPaystackRefunds = vi.fn()
const mockCreatePaystackRefund = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    bookingPayment: {
      findUnique: mockBookingPaymentFindUnique,
      findFirst: mockBookingPaymentFindFirst,
      update: mockBookingPaymentUpdate,
    },
    booking: {
      findUnique: mockBookingFindUnique,
      update: mockBookingUpdate,
      updateMany: mockBookingUpdateMany,
    },
    bookingSlot: {
      update: mockBookingSlotUpdate,
      findUnique: mockBookingSlotFindUnique,
    },
  }),
}))

vi.mock('@/lib/paystack', () => ({
  verifyPaystackPayment: mockVerifyPaystackPayment,
  listPaystackRefunds: mockListPaystackRefunds,
  createPaystackRefund: mockCreatePaystackRefund,
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: mockCreateNotification,
}))

vi.mock('@/lib/logger', () => ({
  logInfo: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('@/lib/feature-flags', () => ({
  getVendorResponseHours: vi.fn(() => 12),
}))

vi.mock('@/lib/booking/refund-guard', () => ({
  claimRefundBooking: vi.fn(async () => ({ claimed: true, claimToken: 'token-new', existingProgress: null })),
  releaseRefundClaim: vi.fn(async () => {}),
}))

const SECRET = 'sk_test_booking_webhook_key'
process.env.PAYSTACK_SECRET_KEY = SECRET

let handleBookingWebhook: typeof import('@/lib/booking/payments-webhook').handleBookingWebhook

beforeAll(async () => {
  ;({ handleBookingWebhook } = await import('@/lib/booking/payments-webhook'))
})

function sign(body: string, key = SECRET): string {
  return crypto.createHmac('sha512', key).update(body).digest('hex')
}

function buildRequest(body: string, signature?: string): NextRequest {
  const headers = new Headers()
  if (signature !== undefined) headers.set('x-paystack-signature', signature)
  return new NextRequest('http://localhost/api/webhooks/paystack', { method: 'POST', headers, body })
}

function createMockBooking(overrides: Record<string, any> = {}) {
  return {
    id: 'booking_1',
    slotId: 'slot_1',
    quantity: 1,
    status: 'PENDING',
    customerId: 'customer_1',
    vendorId: 'vendor_1',
    slot: {
      id: 'slot_1',
      service: { title: 'Test Service' },
      startAt: new Date(Date.now() + 86400000),
      capacity: 10,
      bookedCount: 5,
    },
    service: {
      bookingMode: 'INSTANT',
      depositAmount: 0,
      category: { policy: { depositPct: 0 } },
    },
    customer: { id: 'customer_1', email: 'customer@test.com' },
    vendor: { id: 'vendor_1', email: 'vendor@test.com' },
    ...overrides,
  }
}

function createMockPayment(overrides: Record<string, any> = {}) {
  return {
    id: 'payment_1',
    bookingId: 'booking_1',
    reference: 'BKG_TEST123',
    paystackRef: 'paystack_ref_1',
    amount: 1000,
    currency: 'GHS',
    status: 'PENDING',
    booking: createMockBooking(),
    ...overrides,
  }
}

function createMockPaystackResponse(overrides: Record<string, any> = {}) {
  return {
    status: true,
    data: {
      reference: 'paystack_ref_1',
      status: 'success',
      amount: 100000,
      currency: 'GHS',
      ...overrides,
    },
  }
}

describe('Booking Payments Webhook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCreateNotification.mockResolvedValue({})
    mockBookingSlotFindUnique.mockResolvedValue({ capacity: 10, bookedCount: 5, startAt: new Date(Date.now() + 86400000) })
  })

  describe('Signature verification', () => {
    it('rejects invalid signature with 401', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      const response = await handleBookingWebhook(body, 'invalid_signature', JSON.parse(body))
      expect(response.status).toBe(401)
      expect((await response.json()).error).toBe('Invalid signature')
    })

    it('rejects missing signature with 401', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      const response = await handleBookingWebhook(body, undefined, JSON.parse(body))
      expect(response.status).toBe(401)
    })

    it('accepts valid signature', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'PENDING' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse())
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
    })
  })

  describe('Duplicate webhook handling', () => {
    it('returns 200 for already processed payment (status PAID)', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'PAID' }))

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.alreadyProcessed).toBe(true)
    })

    it('returns 200 for unknown payment reference (idempotent)', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_UNKNOWN' } })
      mockBookingPaymentFindUnique.mockResolvedValue(null)

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.received).toBe(true)
    })

    it('returns 200 for unknown event type', async () => {
      const body = JSON.stringify({ event: 'unknown.event', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'PENDING' }))

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.received).toBe(true)
    })
  })

  describe('Amount and currency validation', () => {
    it('rejects wrong amount', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ amount: 1000, status: 'PENDING' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ amount: 200000 }))

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.error).toBe('Amount mismatch')
      expect(mockBookingPaymentUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'FAILED' } }))
    })

    it('rejects wrong currency', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ currency: 'GHS', status: 'PENDING' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ currency: 'USD' }))

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.error).toBe('Amount mismatch')
    })

    it('accepts correct amount and currency', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ amount: 1000, currency: 'GHS', status: 'PENDING' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ amount: 100000, currency: 'GHS' }))
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})
      mockBookingFindUnique.mockResolvedValue(createMockBooking({ status: 'PENDING' }))

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.bookingStatus).toBe('CONFIRMED')
    })
  })

  describe('Failed payment handling', () => {
    beforeEach(() => {
      mockBookingFindUnique.mockResolvedValue(createMockBooking({ status: 'PENDING' }))
    })

    it('handles abandoned payment', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'PENDING' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ status: 'abandoned' }))
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})
      mockBookingSlotUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      expect(mockBookingUpdate).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'CANCELLED', cancellationReason: 'Payment cancelled' })
      }))
    })

    it('handles cancelled payment', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'PENDING' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ status: 'cancelled' }))
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})
      mockBookingSlotUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      expect(mockBookingUpdate).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'CANCELLED', cancellationReason: expect.stringContaining('cancelled') })
      }))
    })

    it('handles failed payment', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'PENDING' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ status: 'failed' }))
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})
      mockBookingSlotUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      expect(mockBookingUpdate).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'CANCELLED', cancellationReason: expect.stringContaining('failed') })
      }))
    })
  })

  describe('Expired hold + late payment (re-confirm)', () => {
    it('re-confirms booking if slot is free and future', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'PENDING' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ amount: 100000, currency: 'GHS' }))
      mockBookingFindUnique.mockResolvedValue(createMockBooking({ status: 'CANCELLED', slot: { capacity: 10, bookedCount: 4, startAt: new Date(Date.now() + 86400000) } }))
      mockBookingUpdateMany.mockResolvedValue({ count: 1 })
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.reConfirmed).toBe(true)
      expect(json.bookingStatus).toBe('CONFIRMED')
      expect(mockBookingUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'booking_1', status: { in: ['CANCELLED', 'REFUNDED'] } }
      }))
    })

    it('auto-refunds if slot is not free', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'PENDING', paystackRef: 'paystack_ref_1' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ amount: 100000, currency: 'GHS' }))
      mockBookingFindUnique.mockResolvedValue(createMockBooking({ status: 'CANCELLED', slot: { capacity: 10, bookedCount: 10, startAt: new Date(Date.now() + 86400000) } }))
      mockCreatePaystackRefund.mockResolvedValue({ success: true, data: { id: 'refund_1' } })
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.autoRefunded).toBe(true)
      expect(mockCreatePaystackRefund).toHaveBeenCalled()
    })

    it('auto-refunds if slot is in the past', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'PENDING', paystackRef: 'paystack_ref_1' }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ amount: 100000, currency: 'GHS' }))
      mockBookingFindUnique.mockResolvedValue(createMockBooking({ status: 'CANCELLED', slot: { capacity: 10, bookedCount: 4, startAt: new Date(Date.now() - 86400000) } }))
      mockCreatePaystackRefund.mockResolvedValue({ success: true, data: { id: 'refund_1' } })
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.autoRefunded).toBe(true)
    })
  })

  describe('Refund webhook handling', () => {
    beforeEach(() => {
      mockBookingPaymentFindFirst.mockResolvedValue(createMockPayment({ status: 'PAID', paystackRef: 'paystack_ref_1' }))
      mockBookingFindUnique.mockResolvedValue({ status: 'CONFIRMED', slotId: 'slot_1', quantity: 1, customerId: 'customer_1' })
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})
      mockBookingSlotUpdate.mockResolvedValue({})
      mockListPaystackRefunds.mockResolvedValue({ success: true, refunds: [{ id: 'refund_1', amount: 100000, status: 'processed' }] })
    })

    it('handles refund.processed event', async () => {
      const body = JSON.stringify({
        event: 'refund.processed',
        data: { transaction_reference: 'paystack_ref_1', status: 'processed', amount: 100000 }
      })

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.reconciled).toBe(1)
      expect(mockBookingPaymentUpdate).toHaveBeenCalledWith(expect.objectContaining({
        data: { status: 'REFUNDED', refundedAmount: 1000, paystackRefundRef: 'refund_1' }
      }))
    })

    it('does not double-release slot if booking already CANCELLED', async () => {
      const body = JSON.stringify({
        event: 'refund.processed',
        data: { transaction_reference: 'paystack_ref_1', status: 'processed', amount: 100000 }
      })
      mockBookingFindUnique.mockResolvedValue({ status: 'CANCELLED', slotId: 'slot_1', quantity: 1, customerId: 'customer_1' })

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      expect(mockBookingSlotUpdate).not.toHaveBeenCalled()
    })

    it('handles refund.failed event', async () => {
      const body = JSON.stringify({
        event: 'refund.processed',
        data: { transaction_reference: 'paystack_ref_1', status: 'failed', amount: 100000 }
      })
      mockListPaystackRefunds.mockResolvedValue({ success: true, refunds: [{ id: 'refund_1', amount: 100000, status: 'failed' }] })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({ status: 'REFUNDED', paystackRef: 'paystack_ref_1' }))
      mockBookingPaymentUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.reconciled).toBe(0)
    })

    it('handles partial refund (amount less than payment)', async () => {
      const body = JSON.stringify({
        event: 'refund.processed',
        data: { transaction_reference: 'paystack_ref_1', status: 'processed', amount: 50000 }
      })
      mockListPaystackRefunds.mockResolvedValue({ success: true, refunds: [{ id: 'refund_1', amount: 50000, status: 'processed' }] })
      mockBookingPaymentFindFirst.mockResolvedValue(createMockPayment({ status: 'PAID', paystackRef: 'paystack_ref_1', amount: 1000 }))
      mockBookingFindUnique.mockResolvedValue({ status: 'CONFIRMED', slotId: 'slot_1', quantity: 1, customerId: 'customer_1' })
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})
      mockBookingSlotUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.reconciled).toBe(1)
    })

    it('ignores refund with amount greater than payment', async () => {
      const body = JSON.stringify({
        event: 'refund.processed',
        data: { transaction_reference: 'paystack_ref_1', status: 'processed', amount: 200000 }
      })
      mockListPaystackRefunds.mockResolvedValue({ success: true, refunds: [{ id: 'refund_1', amount: 200000, status: 'processed' }] })
      mockBookingPaymentFindFirst.mockResolvedValue(createMockPayment({ status: 'PAID', paystackRef: 'paystack_ref_1', amount: 1000 }))

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.reconciled).toBe(0)
    })
  })

  describe('Error handling', () => {
    it('returns 200 on internal error (never leaks errors)', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockRejectedValue(new Error('Database error'))

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.received).toBe(true)
    })

    it('returns 200 for unparseable JSON body', async () => {
      const body = 'not json'
      const response = await handleBookingWebhook(body, sign(body), {})
      expect(response.status).toBe(200)
    })
  })

  describe('REQUEST mode booking', () => {
    it('sets booking status to PENDING for REQUEST mode', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'BKG_TEST123' } })
      mockBookingPaymentFindUnique.mockResolvedValue(createMockPayment({
        status: 'PENDING',
        booking: createMockBooking({ service: { bookingMode: 'REQUEST', depositAmount: 0, category: { policy: { depositPct: 0 } } } })
      }))
      mockVerifyPaystackPayment.mockResolvedValue(createMockPaystackResponse({ amount: 100000, currency: 'GHS' }))
      mockBookingPaymentUpdate.mockResolvedValue({})
      mockBookingUpdate.mockResolvedValue({})

      const response = await handleBookingWebhook(body, sign(body), JSON.parse(body))
      expect(response.status).toBe(200)
      const json = await response.json()
      expect(json.bookingStatus).toBe('PENDING')
    })
  })
})