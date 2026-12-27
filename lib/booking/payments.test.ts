import { describe, it, expect, vi, beforeEach, beforeAll, type MockedFunction } from 'vitest'
import { Prisma } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  bookingFindUnique: vi.fn(),
  bookingPaymentFindUnique: vi.fn(),
  bookingPaymentCreate: vi.fn(),
  bookingPaymentUpdate: vi.fn(),
  bookingUpdate: vi.fn(),
  bookingSlotUpdate: vi.fn(),
  notificationCreate: vi.fn(),
  createPaystackRefund: vi.fn(),
  executeRaw: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    booking: { findUnique: mocks.bookingFindUnique, update: mocks.bookingUpdate },
    bookingPayment: {
      findUnique: mocks.bookingPaymentFindUnique,
      create: mocks.bookingPaymentCreate,
      update: mocks.bookingPaymentUpdate,
    },
    bookingSlot: { update: mocks.bookingSlotUpdate },
    notification: { create: mocks.notificationCreate },
    $transaction: vi.fn(async (fn: any) => fn({
      booking: { update: mocks.bookingUpdate },
      bookingSlot: { update: mocks.bookingSlotUpdate },
      $queryRaw: mocks.executeRaw,
      $executeRaw: mocks.executeRaw,
    })),
  }),
}))

vi.mock('@/lib/paystack', () => ({
  verifyPaystackPayment: vi.fn(),
  createPaystackRefund: mocks.createPaystackRefund,
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: mocks.notificationCreate,
  NotificationType: {
    BOOKING_CONFIRMED: 'BOOKING_CONFIRMED',
    BOOKING_CANCELLED: 'BOOKING_CANCELLED',
  },
}))

const logger = vi.hoisted(() => ({ errors: [] as string[], infos: [] as string[] }))

vi.mock('@/lib/logger', () => ({
  logError: vi.fn((message: string, meta?: Record<string, unknown>) => {
    logger.errors.push([String(message), JSON.stringify(meta ?? {})].join(' '))
  }),
  logInfo: vi.fn((message: string, meta?: Record<string, unknown>) => {
    logger.infos.push([String(message), JSON.stringify(meta ?? {})].join(' '))
  }),
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

let createBookingPayment: typeof import('./payments').createBookingPayment
let verifyBookingPayment: typeof import('./payments').verifyBookingPayment
let handlePaystackWebhook: typeof import('./payments').handlePaystackWebhook
let getBookingPaymentByReference: typeof import('./payments').getBookingPaymentByReference
let refundBookingPayment: typeof import('./payments').refundBookingPayment
let verifyPaystackPayment: MockedFunction<typeof import('@/lib/paystack').verifyPaystackPayment>

beforeAll(async () => {
  const paymentsMod = await import('./payments')
  createBookingPayment = paymentsMod.createBookingPayment
  verifyBookingPayment = paymentsMod.verifyBookingPayment
  handlePaystackWebhook = paymentsMod.handlePaystackWebhook
  getBookingPaymentByReference = paymentsMod.getBookingPaymentByReference
  refundBookingPayment = paymentsMod.refundBookingPayment
  const paystackMod = await import('@/lib/paystack')
    verifyPaystackPayment = vi.mocked(paystackMod.verifyPaystackPayment)
})

function resetMocks() {
  vi.clearAllMocks()
  logger.errors.length = 0
  logger.infos.length = 0
}

function mockBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking_1',
    totalAmount: new Prisma.Decimal('50.00'),
    currency: 'GHS',
    status: 'PENDING',
    customerId: 'customer_1',
    vendorId: 'vendor_1',
    slotId: 'slot_1',
    quantity: 1,
    slot: { service: { title: 'Test Service' } },
    ...overrides,
  }
}

function mockPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'payment_1',
    bookingId: 'booking_1',
    amount: new Prisma.Decimal('50.00'),
    currency: 'GHS',
    status: 'PENDING',
    reference: 'PAY-abc123',
    paystackRef: 'PS-abc123',
    authorizationUrl: 'https://paystack.com/pay/abc123',
    paidAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    refundedAmount: new Prisma.Decimal(0),
    refundPendingAmount: new Prisma.Decimal(0),
    booking: mockBooking(),
    ...overrides,
  }
}

describe('createBookingPayment', () => {
  beforeEach(() => {
    resetMocks()
    mocks.bookingFindUnique.mockResolvedValue(mockBooking())
    mocks.bookingPaymentFindUnique.mockResolvedValue(null)
    mocks.bookingPaymentCreate.mockResolvedValue(mockPayment())
  })

  it('creates payment successfully', async () => {
    const result = await createBookingPayment({
      bookingId: 'booking_1',
      amount: 5000,
      currency: 'GHS',
      reference: 'PAY-abc123',
      paystackRef: 'PS-abc123',
      authorizationUrl: 'https://paystack.com/pay/abc123',
    })

    expect(result.error).toBeUndefined()
    expect(result.payment).toBeDefined()
    expect(result.payment.id).toBe('payment_1')
    expect(mocks.bookingPaymentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          bookingId: 'booking_1',
          amount: new Prisma.Decimal('50.00'),
          currency: 'GHS',
          status: 'PENDING',
          reference: 'PAY-abc123',
          paystackRef: 'PS-abc123',
          authorizationUrl: 'https://paystack.com/pay/abc123',
        }),
      })
    )
  })

  it('rejects when booking not found', async () => {
    mocks.bookingFindUnique.mockResolvedValue(null)

    const result = await createBookingPayment({
      bookingId: 'nonexistent',
      amount: 5000,
      currency: 'GHS',
      reference: 'PAY-abc123',
    })

    expect(result.error).toBe('Booking not found')
  })

  it('rejects when booking not PENDING', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CONFIRMED' }))

    const result = await createBookingPayment({
      bookingId: 'booking_1',
      amount: 5000,
      currency: 'GHS',
      reference: 'PAY-abc123',
    })

    expect(result.error).toBe('Booking is not in pending status')
  })

  it('rejects when amount does not match', async () => {
    const result = await createBookingPayment({
      bookingId: 'booking_1',
      amount: 6000,
      currency: 'GHS',
      reference: 'PAY-abc123',
    })

    expect(result.error).toBe('Payment amount does not match booking total')
  })

  it('rejects when currency does not match', async () => {
    const result = await createBookingPayment({
      bookingId: 'booking_1',
      amount: 5000,
      currency: 'USD',
      reference: 'PAY-abc123',
    })

    expect(result.error).toBe('Payment currency does not match booking currency')
  })

  it('rejects when payment already exists', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment())

    const result = await createBookingPayment({
      bookingId: 'booking_1',
      amount: 5000,
      currency: 'GHS',
      reference: 'PAY-abc123',
    })

    expect(result.error).toBe('Payment already exists for this booking')
  })
})

describe('verifyBookingPayment', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('verifies payment successfully', async () => {
    const originalBooking = mockBooking({ status: 'PENDING' })
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PENDING', booking: originalBooking }))
    verifyPaystackPayment.mockResolvedValue({
      status: true,
      message: 'Verification successful',
      data: {
        reference: 'PS-abc123',
        amount: 5000,
        currency: 'GHS',
        status: 'success',
        customer: { email: 'customer@test.com', first_name: 'Jane', last_name: 'Doe', phone: null },
        metadata: {},
      },
    })
    mocks.bookingPaymentUpdate.mockResolvedValue(mockPayment({ status: 'PAID', paidAt: new Date() }))
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'CONFIRMED', confirmedAt: new Date() }))

    const result = await verifyBookingPayment('PAY-abc123')

    expect(result.error).toBeUndefined()
    expect(result.payment?.status).toBe('PAID')
    // The function returns the original booking from the payment object
    expect(result.booking?.status).toBe('PENDING')
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'payment_1' },
        data: expect.objectContaining({ status: 'PAID', paidAt: expect.any(Date) }),
      })
    )
    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'booking_1' },
        data: expect.objectContaining({ status: 'CONFIRMED', confirmedAt: expect.any(Date) }),
      })
    )
  })

  it('rejects when payment not found', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(null)

    const result = await verifyBookingPayment('PAY-nonexistent')

    expect(result.error).toBe('Payment not found')
  })

  it('returns early when already PAID', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PAID' }))

    const result = await verifyBookingPayment('PAY-abc123')

    expect(result.error).toBe('Payment already verified')
    expect(verifyPaystackPayment).not.toHaveBeenCalled()
  })

  it('marks FAILED when Paystack verification fails', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PENDING' }))
    verifyPaystackPayment.mockResolvedValue({ status: false, message: 'Verification failed', data: { status: 'failed', amount: 5000, reference: 'PS-abc123', currency: 'GHS', customer: { email: 'customer@test.com', first_name: 'Jane', last_name: 'Doe', phone: null }, metadata: {} } })
    mocks.bookingPaymentUpdate.mockResolvedValue(mockPayment({ status: 'FAILED' }))

    const result = await verifyBookingPayment('PAY-abc123')

    expect(result.error).toBe('Payment verification failed')
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'FAILED' } })
    )
  })

  it('marks FAILED when amount mismatch', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PENDING', amount: new Prisma.Decimal('50.00') }))
    verifyPaystackPayment.mockResolvedValue({ status: true, message: 'Verification successful', data: { status: 'success', amount: 6000, reference: 'PS-abc123', currency: 'GHS', customer: { email: 'customer@test.com', first_name: 'Jane', last_name: 'Doe', phone: null }, metadata: {} } })
    mocks.bookingPaymentUpdate.mockResolvedValue(mockPayment({ status: 'FAILED' }))

    const result = await verifyBookingPayment('PAY-abc123')

    expect(result.error).toBe('Payment amount mismatch')
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'FAILED' } })
    )
  })

  it('sends confirmation notifications on success', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PENDING' }))
    verifyPaystackPayment.mockResolvedValue({ status: true, message: 'Verification successful', data: { status: 'success', amount: 5000, reference: 'PS-abc123', currency: 'GHS', customer: { email: 'customer@test.com', first_name: 'Jane', last_name: 'Doe', phone: null }, metadata: {} } })
    mocks.bookingPaymentUpdate.mockResolvedValue(mockPayment({ status: 'PAID', paidAt: new Date() }))
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'CONFIRMED', confirmedAt: new Date() }))

    await verifyBookingPayment('PAY-abc123')

    expect(mocks.notificationCreate).toHaveBeenCalledTimes(2)
    expect(mocks.notificationCreate).toHaveBeenCalledWith(
      'customer_1',
      'BOOKING_CONFIRMED',
      'Booking Confirmed',
      'Your booking for "Test Service" has been confirmed. Payment received.'
    )
    expect(mocks.notificationCreate).toHaveBeenCalledWith(
      'vendor_1',
      'BOOKING_CONFIRMED',
      'Booking Confirmed',
      'A booking for your service "Test Service" has been confirmed and paid.'
    )
  })
})

describe('handlePaystackWebhook', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('handles charge.success event', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PENDING' }))
    mocks.bookingPaymentUpdate.mockResolvedValue({})
    mocks.bookingUpdate.mockResolvedValue({})
    mocks.bookingSlotUpdate.mockResolvedValue({})

    const result = await handlePaystackWebhook('PAY-abc123', 'charge.success')

    expect(result.success).toBe(true)
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'PAID', paidAt: expect.any(Date) } })
    )
    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'CONFIRMED', confirmedAt: expect.any(Date) } })
    )
  })

  it('returns early if already PAID', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PAID' }))

    const result = await handlePaystackWebhook('PAY-abc123', 'charge.success')

    expect(result.success).toBe(true)
    expect(mocks.bookingPaymentUpdate).not.toHaveBeenCalled()
  })

  it('handles charge.failed event', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PENDING' }))
    mocks.bookingPaymentUpdate.mockResolvedValue({})
    mocks.bookingUpdate.mockResolvedValue({})
    mocks.bookingSlotUpdate.mockResolvedValue({})

    const result = await handlePaystackWebhook('PAY-abc123', 'charge.failed')

    expect(result.success).toBe(true)
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'FAILED' } })
    )
    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'CANCELLED', cancelledAt: expect.any(Date), cancellationReason: 'Payment failed' } })
    )
    expect(mocks.bookingSlotUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { bookedCount: { decrement: 1 }, status: 'AVAILABLE' } })
    )
  })

  it('rejects when payment not found', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(null)

    const result = await handlePaystackWebhook('PAY-nonexistent', 'charge.success')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Payment not found')
  })
})

describe('getBookingPaymentByReference', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('fetches payment with booking relations', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment())

    const result = await getBookingPaymentByReference('PAY-abc123')

    expect(result).toBeDefined()
    expect(result.id).toBe('payment_1')
    expect(mocks.bookingPaymentFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { reference: 'PAY-abc123' } })
    )
  })
})

describe('refundBookingPayment', () => {
  beforeEach(() => {
    resetMocks()
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PAID', paystackRef: 'PS-abc123' }))
    mocks.createPaystackRefund.mockResolvedValue({ success: true, refund: { id: 1, reference: 'REF-123', amount: 5000, status: 'processed' } })
    mocks.bookingPaymentUpdate.mockResolvedValue({})
    mocks.bookingUpdate.mockResolvedValue({})
    mocks.bookingSlotUpdate.mockResolvedValue({})
    mocks.executeRaw.mockResolvedValue([{ id: 'payment_1' }])
  })

  it('processes full refund successfully', async () => {
    const result = await refundBookingPayment('payment_1', 5000, 'Customer request')

    expect(result.success).toBe(true)
    expect(mocks.createPaystackRefund).toHaveBeenCalledWith('PS-abc123', 5000)
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'payment_1' }, data: { paystackRefundRef: 'REF-123' } })
    )
    expect(mocks.bookingUpdate).not.toHaveBeenCalled()
    expect(mocks.bookingSlotUpdate).not.toHaveBeenCalled()
  })

  it('rejects when payment not found', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(null)

    const result = await refundBookingPayment('nonexistent', 5000, 'Test')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Payment not found')
  })

  it('rejects when payment not PAID', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PENDING' }))

    const result = await refundBookingPayment('payment_1', 5000, 'Test')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Payment is not in paid status')
  })

  it('rejects when refund amount exceeds payment', async () => {
    const result = await refundBookingPayment('payment_1', 6000, 'Test')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Refund amount exceeds payment amount')
  })

  it('rejects when Paystack refund fails', async () => {
    mocks.createPaystackRefund.mockResolvedValue({ success: false, error: { message: 'Refund failed' } })

    const result = await refundBookingPayment('payment_1', 5000, 'Test')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Refund failed')
  })

  it('processes partial refund without cancelling booking', async () => {
    const result = await refundBookingPayment('payment_1', 2500, 'Partial refund')

    expect(result.success).toBe(true)
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'payment_1' }, data: { paystackRefundRef: 'REF-123' } })
    )
    expect(mocks.bookingUpdate).not.toHaveBeenCalled()
    expect(mocks.bookingSlotUpdate).not.toHaveBeenCalled()
  })

  it('sends refund notification', async () => {
    await refundBookingPayment('payment_1', 5000, 'Test')

    expect(mocks.notificationCreate).toHaveBeenCalledWith(
      'customer_1',
      'BOOKING_CANCELLED',
      'Refund Initiated',
      'A refund of 50 GHS has been initiated for your booking. It will be completed once processed by the payment provider.'
    )
  })

  it('rolls back the reservation only when Paystack definitely rejects the refund', async () => {
    mocks.createPaystackRefund.mockResolvedValue({
      success: false,
      error: { code: 'API_ERROR', message: 'Refund declined', httpStatus: 422, messageSource: 'PAYSTACK' },
    })
    mocks.executeRaw.mockResolvedValue([{ id: 'payment_1' }])

    const result = await refundBookingPayment('payment_1', 5000, 'Test')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Refund declined')
    expect(result.needsManualCheck).toBeUndefined()
    expect(mocks.createPaystackRefund).toHaveBeenCalledTimes(1)
    // Reservation rolled back: both refundedAmount and refundPendingAmount decremented.
    const rollbackCall = mocks.executeRaw.mock.calls.find((c: any) => {
      const sql = (c[0] as any)?.strings?.join('') ?? ''
      return typeof sql === 'string' && sql.includes('GREATEST("refundedAmount" -') && sql.includes('GREATEST("refundPendingAmount" -')
    })
    expect(rollbackCall).toBeTruthy()
    expect(mocks.bookingPaymentUpdate).not.toHaveBeenCalled()
  })

  it('keeps the reservation and marks manual check on Paystack timeout, never re-sends', async () => {
    mocks.createPaystackRefund.mockResolvedValue({
      success: false,
      error: { code: 'TIMEOUT', message: 'Paystack refund request timed out' },
    })

    const result = await refundBookingPayment('payment_1', 5000, 'Test')

    expect(result.success).toBe(false)
    expect(result.needsManualCheck).toBe(true)
    expect(mocks.createPaystackRefund).toHaveBeenCalledTimes(1)
    // Reservation kept: only the initial reservation query ran, no rollback.
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'payment_1' }, data: { paystackRefundRef: 'paystack-refund-manual-check' } })
    )
  })

  it('keeps the reservation and marks manual check on a network error, never re-sends', async () => {
    mocks.createPaystackRefund.mockResolvedValue({
      success: false,
      error: { code: 'NETWORK_ERROR', message: 'connect ECONNREFUSED' },
    })

    const result = await refundBookingPayment('payment_1', 5000, 'Test')

    expect(result.success).toBe(false)
    expect(result.needsManualCheck).toBe(true)
    expect(mocks.createPaystackRefund).toHaveBeenCalledTimes(1)
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { paystackRefundRef: 'paystack-refund-manual-check' } })
    )
  })

  it('keeps the reservation and marks manual check on an unclear/generic Paystack response', async () => {
    mocks.createPaystackRefund.mockResolvedValue({
      success: false,
      error: { code: 'API_ERROR', message: 'Refund failed', httpStatus: 500, messageSource: 'GENERIC' },
    })

    const result = await refundBookingPayment('payment_1', 5000, 'Test')

    expect(result.success).toBe(false)
    expect(result.needsManualCheck).toBe(true)
    expect(mocks.createPaystackRefund).toHaveBeenCalledTimes(1)
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { paystackRefundRef: 'paystack-refund-manual-check' } })
    )
  })

  it('keeps the reservation and marks manual check on a Paystack 5xx rejection, never re-sends', async () => {
    mocks.createPaystackRefund.mockResolvedValue({
      success: false,
      error: { code: 'API_ERROR', message: 'Refund failed', httpStatus: 500, messageSource: 'PAYSTACK' },
    })

    const result = await refundBookingPayment('payment_1', 5000, 'Test')

    expect(result.success).toBe(false)
    expect(result.needsManualCheck).toBe(true)
    expect(mocks.createPaystackRefund).toHaveBeenCalledTimes(1)
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { paystackRefundRef: 'paystack-refund-manual-check' } })
    )
  })

  it('keeps the reservation and marks manual check on Paystack 429 and 408, never re-sends', async () => {
    for (const httpStatus of [429, 408]) {
      vi.clearAllMocks()
      mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({ status: 'PAID', paystackRef: 'PS-abc123' }))
      mocks.executeRaw.mockResolvedValue([{ id: 'payment_1' }])
      mocks.createPaystackRefund.mockResolvedValue({
        success: false,
        error: { code: 'API_ERROR', message: 'Refund failed', httpStatus, messageSource: 'PAYSTACK' },
      })

      const result = await refundBookingPayment('payment_1', 5000, 'Test')

      expect(result.success).toBe(false)
      expect(result.needsManualCheck).toBe(true)
      expect(mocks.createPaystackRefund).toHaveBeenCalledTimes(1)
      expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
      expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ data: { paystackRefundRef: 'paystack-refund-manual-check' } })
      )
    }
  })

  it('never re-sends to Paystack when a refund is already pending manual check', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(
      mockPayment({ status: 'PAID', paystackRef: 'PS-abc123', paystackRefundRef: 'paystack-refund-manual-check' })
    )

    const result = await refundBookingPayment('payment_1', 5000, 'Test')

    expect(result.success).toBe(false)
    expect(result.needsManualCheck).toBe(true)
    expect(mocks.createPaystackRefund).not.toHaveBeenCalled()
    expect(mocks.executeRaw).not.toHaveBeenCalled()
  })

  it('reserves both refundedAmount and refundPendingAmount when initiating a refund', async () => {
    await refundBookingPayment('payment_1', 5000, 'Customer request')

    const reserveCall = mocks.executeRaw.mock.calls.find((c: any) => {
      const sql = (c[0] as any)?.strings?.join('') ?? ''
      return typeof sql === 'string' && sql.includes('"refundPendingAmount" = "refundPendingAmount" +')
    })
    expect(reserveCall).toBeTruthy()
  })

  it('keeps both refundedAmount and refundPendingAmount when Paystack accepts (acceptance is not confirmation)', async () => {
    await refundBookingPayment('payment_1', 5000, 'Customer request')

    // After acceptance, only the paystackRefundRef update runs; no reset of refundPendingAmount.
    const refundPendingResetCall = mocks.bookingPaymentUpdate.mock.calls.find((c: any) => {
      const data = c[0]?.data ?? {}
      return data.refundPendingAmount === 0
    })
    expect(refundPendingResetCall).toBeUndefined()
    expect(mocks.bookingPaymentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'payment_1' }, data: { paystackRefundRef: 'REF-123' } })
    )
  })

  it('releases both refundedAmount and refundPendingAmount when Paystack fails', async () => {
    mocks.createPaystackRefund.mockResolvedValue({
      success: false,
      error: { code: 'API_ERROR', message: 'Refund failed', httpStatus: 422, messageSource: 'PAYSTACK' },
    })
    mocks.executeRaw.mockResolvedValue([{ id: 'payment_1' }])

    await refundBookingPayment('payment_1', 5000, 'Test')

    const rollbackCall = mocks.executeRaw.mock.calls.find((c: any) => {
      const sql = (c[0] as any)?.strings?.join('') ?? ''
      return typeof sql === 'string' && sql.includes('GREATEST("refundedAmount" -') && sql.includes('GREATEST("refundPendingAmount" -')
    })
    expect(rollbackCall).toBeTruthy()
  })
})