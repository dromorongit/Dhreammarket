import { describe, it, expect, vi, beforeEach, beforeAll, type MockedFunction } from 'vitest'
import { Prisma } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  bookingFindUnique: vi.fn(),
  bookingPaymentFindUnique: vi.fn(),
  bookingPaymentFindFirst: vi.fn(),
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
      findFirst: mocks.bookingPaymentFindFirst,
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
let getBookingPaymentByReference: typeof import('./payments').getBookingPaymentByReference
let refundBookingPayment: typeof import('./payments').refundBookingPayment

beforeAll(async () => {
  const paymentsMod = await import('./payments')
  createBookingPayment = paymentsMod.createBookingPayment
  getBookingPaymentByReference = paymentsMod.getBookingPaymentByReference
  refundBookingPayment = paymentsMod.refundBookingPayment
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
    mocks.bookingPaymentFindFirst.mockResolvedValue(null)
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

  it('refuses when a PAID payment already exists', async () => {
    mocks.bookingPaymentFindFirst.mockResolvedValue(mockPayment({ status: 'PAID' }))

    const result = await createBookingPayment({
      bookingId: 'booking_1',
      amount: 5000,
      currency: 'GHS',
      reference: 'PAY-abc123',
    })

    expect(result.error).toBe('Booking already paid')
    expect(mocks.bookingPaymentCreate).not.toHaveBeenCalled()
  })

  it('reuses the existing PENDING payment checkout URL instead of creating a new one', async () => {
    mocks.bookingPaymentFindFirst.mockResolvedValue(mockPayment({ status: 'PENDING', authorizationUrl: 'https://paystack.com/pay/existing' }))

    const result = await createBookingPayment({
      bookingId: 'booking_1',
      amount: 5000,
      currency: 'GHS',
      reference: 'PAY-abc123',
      paystackRef: 'PS-new',
      authorizationUrl: 'https://paystack.com/pay/new',
    })

    expect(result.error).toBeUndefined()
    expect(result.reused).toBe(true)
    expect(result.checkoutUrl).toBe('https://paystack.com/pay/existing')
    expect(result.payment.id).toBe('payment_1')
    expect(mocks.bookingPaymentCreate).not.toHaveBeenCalled()
  })

  it('returns needsCheckout when no payment exists and no Paystack ref is supplied', async () => {
    mocks.bookingPaymentFindFirst.mockResolvedValue(null)

    const result = await createBookingPayment({
      bookingId: 'booking_1',
      amount: 5000,
      currency: 'GHS',
      reference: 'PAY-abc123',
    })

    expect(result.error).toBeUndefined()
    expect(result.needsCheckout).toBe(true)
    expect(result.payment).toBeNull()
    expect(mocks.bookingPaymentCreate).not.toHaveBeenCalled()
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
    mocks.bookingPaymentUpdate.mockResolvedValue({})
    mocks.bookingUpdate.mockResolvedValue({})
    mocks.bookingSlotUpdate.mockResolvedValue({})
    mocks.executeRaw.mockResolvedValue([{ id: 'payment_1' }])
  })

  it('processes refund successfully without calling Paystack', async () => {
    const result = await refundBookingPayment('payment_1', 5000, 'Customer request')

    expect(result.success).toBe(true)
    expect(mocks.createPaystackRefund).not.toHaveBeenCalled()
    expect(mocks.bookingPaymentUpdate).not.toHaveBeenCalled()
    expect(mocks.bookingUpdate).not.toHaveBeenCalled()
    expect(mocks.bookingSlotUpdate).not.toHaveBeenCalled()
    expect(result.needsManualCheck).toBeUndefined()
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

  it('rejects when refund amount exceeds remaining', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({
      status: 'PAID',
      amount: '100.00',
      refundedAmount: '80.00',
    }))

    const result = await refundBookingPayment('payment_1', 3000, 'Test')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Refund amount exceeds remaining refundable amount')
  })

  it('sends refund will be processed notification', async () => {
    await refundBookingPayment('payment_1', 5000, 'Test')

    expect(mocks.notificationCreate).toHaveBeenCalledWith(
      'customer_1',
      'BOOKING_CANCELLED',
      'Refund Will Be Processed',
      expect.stringContaining('will be processed')
    )
  })

  it('does not send notification when no customer', async () => {
    mocks.bookingPaymentFindUnique.mockResolvedValue(mockPayment({
      status: 'PAID',
      paystackRef: 'PS-abc123',
      booking: { customerId: null },
    }))

    const result = await refundBookingPayment('payment_1', 5000, 'Test')

    expect(result.success).toBe(true)
    expect(mocks.notificationCreate).not.toHaveBeenCalled()
  })
})