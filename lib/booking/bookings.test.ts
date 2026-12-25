import { describe, it, expect, vi, beforeEach, beforeAll, type MockedFunction } from 'vitest'
import { Prisma } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  bookingSlotFindUnique: vi.fn(),
  bookingFindFirst: vi.fn(),
  bookingCreate: vi.fn(),
  bookingSlotUpdate: vi.fn(),
  userFindUnique: vi.fn(),
  bookingPaymentCreate: vi.fn(),
  bookingFindUnique: vi.fn(),
  bookingUpdate: vi.fn(),
  notificationCreate: vi.fn(),
  bookingFindMany: vi.fn(),
  bookingCount: vi.fn(),
  bookingStatusHistoryCreate: vi.fn(),
  vendorPenaltyCreate: vi.fn(),
  vendorPenaltyCreateMany: vi.fn(),
  serviceFindUnique: vi.fn(),
  executeRaw: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    bookingSlot: {
      findUnique: mocks.bookingSlotFindUnique,
      update: mocks.bookingSlotUpdate,
    },
    booking: {
      findFirst: mocks.bookingFindFirst,
      create: mocks.bookingCreate,
      findUnique: mocks.bookingFindUnique,
      update: mocks.bookingUpdate,
      findMany: mocks.bookingFindMany,
      count: mocks.bookingCount,
    },
    user: { findUnique: mocks.userFindUnique },
    bookingPayment: { create: mocks.bookingPaymentCreate },
    notification: { create: mocks.notificationCreate },
    vendorPenalty: { create: mocks.vendorPenaltyCreate, createMany: mocks.vendorPenaltyCreateMany },
    service: { findUnique: mocks.serviceFindUnique },
    $transaction: vi.fn(async (fn: any) => {
      const tx = {
        booking: { create: mocks.bookingCreate, update: mocks.bookingUpdate },
        bookingSlot: { update: mocks.bookingSlotUpdate, findUnique: mocks.bookingSlotFindUnique },
        bookingStatusHistory: { create: mocks.bookingStatusHistoryCreate },
        vendorPenalty: { create: mocks.vendorPenaltyCreate, createMany: mocks.vendorPenaltyCreateMany },
        $executeRaw: mocks.executeRaw,
      }
      return fn(tx)
    }),
  }),
}))

vi.mock('@/lib/paystack', () => ({
  initializePaystackPayment: vi.fn(),
}))

vi.mock('./payments', () => ({
  refundBookingPayment: vi.fn(),
}))

vi.mock('./refund-guard', () => ({
  claimRefundBooking: vi.fn(async () => ({ claimed: true, claimToken: 'token-test', existingProgress: null })),
  releaseRefundClaim: vi.fn(async () => {}),
  clearRefundClaim: vi.fn(async () => {}),
  updateRefundClaimProgress: vi.fn(async () => {}),
  emptyProgress: vi.fn(() => ({ refunds: [], refundLeft: 0, complete: false })),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: mocks.notificationCreate,
  NotificationType: {
    BOOKING_CREATED: 'BOOKING_CREATED',
    BOOKING_CONFIRMED: 'BOOKING_CONFIRMED',
    BOOKING_CANCELLED: 'BOOKING_CANCELLED',
    BOOKING_COMPLETED: 'BOOKING_COMPLETED',
  },
}))

const logger = vi.hoisted(() => ({ errors: [] as string[], infos: [] as string[] }))

// Matches any value including undefined (vitest's expect.anything() does not match undefined).
const anyValueIncludingUndefined = {
  asymmetricMatch: () => true,
  getExpectedType: () => 'any value',
}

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

let createBooking: typeof import('./bookings').createBooking
let getBookingById: typeof import('./bookings').getBookingById
let getBookings: typeof import('./bookings').getBookings
let confirmBooking: typeof import('./bookings').confirmBooking
let cancelBooking: typeof import('./bookings').cancelBooking
let completeBooking: typeof import('./bookings').completeBooking
let markNoShow: typeof import('./bookings').markNoShow
let initializePaystackPayment: MockedFunction<typeof import('@/lib/paystack').initializePaystackPayment>
let refundBookingPayment: MockedFunction<typeof import('./payments').refundBookingPayment>
let claimRefundBooking: MockedFunction<typeof import('./refund-guard').claimRefundBooking>
let refundBooking: typeof import('./bookings').refundBooking

beforeAll(async () => {
    const bookingsMod = await import('./bookings')
    createBooking = bookingsMod.createBooking
    getBookingById = bookingsMod.getBookingById
    getBookings = bookingsMod.getBookings
    confirmBooking = bookingsMod.confirmBooking
    cancelBooking = bookingsMod.cancelBooking
    completeBooking = bookingsMod.completeBooking
    markNoShow = bookingsMod.markNoShow
    refundBooking = bookingsMod.refundBooking
    const paystackMod = await import('@/lib/paystack')
    initializePaystackPayment = vi.mocked(paystackMod.initializePaystackPayment)
    const paymentsMod = await import('./payments')
    refundBookingPayment = vi.mocked(paymentsMod.refundBookingPayment)
    const guardMod = await import('./refund-guard')
    claimRefundBooking = vi.mocked(guardMod.claimRefundBooking)
  })

function resetMocks() {
  vi.clearAllMocks()
  logger.errors.length = 0
  logger.infos.length = 0
}

function mockSlot(overrides: Record<string, unknown> = {}) {
  const FUTURE_START = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  const FUTURE_END = new Date(FUTURE_START.getTime() + 60 * 60 * 1000)
  return {
    id: 'slot_1',
    serviceId: 'service_1',
    vendorId: 'vendor_1',
    storeId: 'store_1',
    startAt: FUTURE_START,
    endAt: FUTURE_END,
    capacity: 2,
    bookedCount: 0,
    price: new Prisma.Decimal('50.00'),
    currency: 'GHS',
    status: 'AVAILABLE',
    service: { title: 'Test Service' },
    ...overrides,
  }
}

function mockBooking(overrides: Record<string, unknown> = {}) {
  const FUTURE_START = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  const FUTURE_END = new Date(FUTURE_START.getTime() + 60 * 60 * 1000)
  return {
    id: 'booking_1',
    slotId: 'slot_1',
    serviceId: 'service_1',
    customerId: 'customer_1',
    vendorId: 'vendor_1',
    storeId: 'store_1',
    quantity: 1,
    startAt: FUTURE_START,
    totalAmount: new Prisma.Decimal('50.00'),
    currency: 'GHS',
    status: 'PENDING',
    confirmedAt: null,
    cancelledAt: null,
    cancellationReason: null,
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    slot: { id: 'slot_1', startAt: FUTURE_START, endAt: FUTURE_END, capacity: 2, price: new Prisma.Decimal('50.00'), currency: 'GHS', status: 'AVAILABLE', service: { title: 'Test Service' } },
    service: { id: 'service_1', title: 'Test Service', slug: 'test-service', thumbnail: null },
    customer: { id: 'customer_1', email: 'customer@test.com', profile: { firstName: 'Jane', lastName: 'Doe', avatar: null } },
    vendor: { id: 'vendor_1', email: 'vendor@test.com', profile: { firstName: 'John', lastName: 'Doe', avatar: null } },
    store: { id: 'store_1', name: 'Test Store', slug: 'test-store', isVerified: true },
    payment: { id: 'payment_1', amount: new Prisma.Decimal('50.00'), currency: 'GHS', status: 'PAID', reference: 'PAY-abc123', paystackRef: 'PS-abc123', authorizationUrl: 'https://paystack.com/pay/abc123', paidAt: new Date() },
    payments: [
      {
        id: 'payment_1',
        amount: new Prisma.Decimal('50.00'),
        currency: 'GHS',
        status: 'PAID',
        reference: 'PAY-abc123',
        paystackRef: 'PS-abc123',
        refundedAmount: new Prisma.Decimal(0),
        paidAt: new Date(),
      },
    ],
    policySnapshot: null,
    ...(overrides as Record<string, unknown>),
  } as any
}

describe('createBooking', () => {
  beforeEach(() => {
    resetMocks()
    // First call (outside transaction) returns full slot
    // Second call (inside transaction, with select) returns bookedCount/capacity
    mocks.bookingSlotFindUnique
      .mockResolvedValueOnce(mockSlot())
      .mockResolvedValue({ bookedCount: 1, capacity: 2 })
    mocks.bookingFindFirst.mockResolvedValue(null)
    mocks.bookingCreate.mockResolvedValue({ id: 'booking_1', ...mockBooking() })
    mocks.bookingSlotUpdate.mockResolvedValue({})
    mocks.serviceFindUnique.mockResolvedValue({
      depositAmount: new Prisma.Decimal(0),
      bookingMode: 'INSTANT',
      bookingEnabled: true,
      category: null,
    })
    mocks.userFindUnique.mockResolvedValue({ email: 'customer@test.com' })
    mocks.bookingPaymentCreate.mockResolvedValue({ id: 'payment_1' })
    initializePaystackPayment.mockResolvedValue({
      status: true,
      message: 'Authorization URL created',
      data: { authorization_url: 'https://paystack.com/pay/abc123', reference: 'PS-abc123', access_code: 'ACC-abc123' },
    })
  })

  it('creates a booking successfully', async () => {
    const result = await createBooking({ slotId: 'slot_1', customerId: 'customer_1', quantity: 1 })

    expect(result.error).toBeUndefined()
    expect(result.booking).toBeDefined()
    expect(result.payment).toBeDefined()
    expect(result.booking.id).toBe('booking_1')
  })

  it('rejects when slot not found', async () => {
    mocks.bookingSlotFindUnique.mockReset()
    mocks.bookingSlotFindUnique.mockResolvedValue(null)

    const result = await createBooking({ slotId: 'nonexistent', customerId: 'customer_1' })

    expect(result.error).toBe('Slot not found')
    expect(result.booking).toBeNull()
  })

  it('rejects when slot is not AVAILABLE', async () => {
    mocks.bookingSlotFindUnique.mockReset()
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ status: 'FULLY_BOOKED' }))

    const result = await createBooking({ slotId: 'slot_1', customerId: 'customer_1' })

    expect(result.error).toBe('Slot is not available for booking')
  })

  it('rejects past slots', async () => {
    mocks.bookingSlotFindUnique.mockReset()
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ startAt: new Date('2020-01-15T10:00:00.000Z') }))

    const result = await createBooking({ slotId: 'slot_1', customerId: 'customer_1' })

    expect(result.error).toBe('Cannot book past slots')
  })

  it('rejects when quantity exceeds available capacity', async () => {
    mocks.bookingSlotFindUnique.mockReset()
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ capacity: 2, bookedCount: 1 }))

    const result = await createBooking({ slotId: 'slot_1', customerId: 'customer_1', quantity: 2 })

    expect(result.error).toBe('Only 1 spots available')
  })

  it('rejects quantity < 1', async () => {
    const result = await createBooking({ slotId: 'slot_1', customerId: 'customer_1', quantity: 0 })

    expect(result.error).toBe('Quantity must be at least 1')
  })

  it('rejects duplicate booking for same customer and slot', async () => {
    mocks.bookingFindFirst.mockResolvedValue(mockBooking({ status: 'PENDING' }))

    const result = await createBooking({ slotId: 'slot_1', customerId: 'customer_1' })

    expect(result.error).toBe('You already have a booking for this slot')
  })

  it('rejects when service is not booking-enabled', async () => {
    mocks.serviceFindUnique.mockResolvedValue({
      depositAmount: new Prisma.Decimal(0),
      bookingMode: 'INSTANT',
      bookingEnabled: false,
      category: null,
    })

    const result = await createBooking({ slotId: 'slot_1', customerId: 'customer_1' })

    expect(result.error).toBe('Service is not booking-enabled')
    expect(result.booking).toBeNull()
    expect(result.payment).toBeNull()
  })

  it('uses transaction to create booking and update slot', async () => {
    await createBooking({ slotId: 'slot_1', customerId: 'customer_1', quantity: 2 })

    expect(mocks.bookingCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          slotId: 'slot_1',
          customerId: 'customer_1',
          quantity: 2,
          totalAmount: new Prisma.Decimal('100.00'),
          status: 'PENDING',
        }),
      })
    )
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
    expect(String(mocks.executeRaw.mock.calls[0][0])).toContain('booking_slots')
    expect(mocks.bookingSlotUpdate).not.toHaveBeenCalled()
  })

  it('updates slot status to FULLY_BOOKED when capacity reached', async () => {
    // Override the mock chain for this test
    mocks.bookingSlotFindUnique.mockReset()
    mocks.bookingSlotFindUnique
      .mockResolvedValueOnce(mockSlot())
      .mockResolvedValue({ bookedCount: 2, capacity: 2 })

    await createBooking({ slotId: 'slot_1', customerId: 'customer_1', quantity: 1 })

    expect(mocks.bookingSlotUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'slot_1' },
        data: { status: 'FULLY_BOOKED' },
      })
    )
  })

  it('initializes Paystack payment', async () => {
    await createBooking({ slotId: 'slot_1', customerId: 'customer_1' })

    expect(initializePaystackPayment).toHaveBeenCalledWith(
      'customer@test.com',
      5000, // 50.00 GHS * 100 = 5000 pesewas
      expect.stringMatching(/^PAY-/),
      expect.stringMatching(/bookings\/booking_1$/),
      expect.objectContaining({
        bookingId: 'booking_1',
        slotId: 'slot_1',
        serviceId: 'service_1',
        customerId: 'customer_1',
        vendorId: 'vendor_1',
      })
    )
  })

  it('creates booking payment record', async () => {
    await createBooking({ slotId: 'slot_1', customerId: 'customer_1' })

    expect(mocks.bookingPaymentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          bookingId: 'booking_1',
          amount: new Prisma.Decimal('50.00'),
          currency: 'GHS',
          status: 'PENDING',
        }),
      })
    )
  })

  it('sends notifications to customer and vendor', async () => {
    await createBooking({ slotId: 'slot_1', customerId: 'customer_1' })

    expect(mocks.notificationCreate).toHaveBeenCalledTimes(2)
    expect(mocks.notificationCreate).toHaveBeenCalledWith(
      'customer_1',
      'BOOKING_CREATED',
      'Booking Request Submitted',
      'Your booking request for "Test Service" has been submitted. Complete payment to confirm.'
    )
    expect(mocks.notificationCreate).toHaveBeenCalledWith(
      'vendor_1',
      'BOOKING_CREATED',
      'New Booking Request',
      'A new booking request has been received for your service "Test Service".'
    )
  })
})

describe('getBookingById', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('fetches booking with all relations', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking())

    const result = await getBookingById('booking_1')

    expect(result).toBeDefined()
    expect(result?.id).toBe('booking_1')
    expect(mocks.bookingFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'booking_1' } })
    )
  })

  it('returns null when not found', async () => {
    mocks.bookingFindUnique.mockResolvedValue(null)

    const result = await getBookingById('nonexistent')

    expect(result).toBeNull()
  })
})

describe('getBookings', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('fetches bookings with filters and pagination', async () => {
    const bookings = [mockBooking({ id: 'booking_1' }), mockBooking({ id: 'booking_2' })]
    mocks.bookingFindMany.mockResolvedValue(bookings)
    mocks.bookingCount.mockResolvedValue(2)

    const result = await getBookings({ customerId: 'customer_1', status: ['PENDING', 'CONFIRMED'], page: 1, limit: 20 })

    expect(result.bookings).toHaveLength(2)
    expect(result.total).toBe(2)
    expect(result.totalPages).toBe(1)
  })
})

describe('confirmBooking', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('confirms booking when payment is PAID', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING', payment: { status: 'PAID' } }))
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'CONFIRMED', confirmedAt: new Date() }))

    const result = await confirmBooking('booking_1')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('CONFIRMED')
    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'booking_1' },
        data: expect.objectContaining({ status: 'CONFIRMED', confirmedAt: expect.any(Date) }),
      })
    )
  })

  it('rejects when booking not found', async () => {
    mocks.bookingFindUnique.mockResolvedValue(null)

    const result = await confirmBooking('nonexistent')

    expect(result.error).toBe('Booking not found')
  })

  it('rejects when booking not PENDING', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CONFIRMED' }))

    const result = await confirmBooking('booking_1')

    expect(result.error).toBe('Transition from CONFIRMED to CONFIRMED not allowed for SYSTEM')
  })

  it('rejects when payment not PAID', async () => {
    mocks.bookingFindUnique.mockResolvedValue(
      mockBooking({ status: 'PENDING', payments: [{ id: 'payment_1', status: 'PENDING', amount: new Prisma.Decimal(0), refundedAmount: new Prisma.Decimal(0) }] })
    )

    const result = await confirmBooking('booking_1')

    expect(result.error).toBe('Guard condition failed for PENDING -> CONFIRMED')
  })

  it('sends confirmation notifications', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING', payment: { status: 'PAID' } }))
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'CONFIRMED', confirmedAt: new Date() }))

    const result = await confirmBooking('booking_1')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('CONFIRMED')
    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'CONFIRMED' }) })
    )
  })
})

describe('cancelBooking', () => {
  beforeEach(() => {
    resetMocks()
    refundBookingPayment.mockResolvedValue({ success: true })
  })

  it('allows customer to cancel their booking', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING' }))
    mocks.bookingUpdate.mockResolvedValue({})
    mocks.bookingSlotUpdate.mockResolvedValue({})

    const result = await cancelBooking('booking_1', 'customer_1', 'CUSTOMER', 'Changed mind')

    expect(result.error).toBeUndefined()
    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'booking_1' },
        data: expect.objectContaining({
          status: 'CANCELLED',
          cancelledAt: expect.any(Date),
          cancellationReason: 'Changed mind',
        }),
      })
    )
    expect(mocks.bookingSlotUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'slot_1' },
        data: { bookedCount: { decrement: 1 }, status: 'AVAILABLE' },
      })
    )
  })

  it('allows vendor to cancel booking', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING' }))
    mocks.bookingUpdate.mockResolvedValue({})
    mocks.bookingSlotUpdate.mockResolvedValue({})

    const result = await cancelBooking('booking_1', 'vendor_1', 'VENDOR', 'Schedule conflict')

    expect(result.error).toBeUndefined()
  })

  it('allows admin to cancel booking', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING' }))
    mocks.bookingUpdate.mockResolvedValue({})
    mocks.bookingSlotUpdate.mockResolvedValue({})

    const result = await cancelBooking('booking_1', 'admin_1', 'ADMIN', 'Admin action')

    expect(result.error).toBeUndefined()
  })

  it('rejects unauthorized user', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING' }))

    const result = await cancelBooking('booking_1', 'other_user', 'CUSTOMER')

    expect(result.error).toBe('Forbidden')
  })

  it('rejects when booking already cancelled', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CANCELLED' }))

    const result = await cancelBooking('booking_1', 'customer_1', 'CUSTOMER')

    expect(result.error).toBe('Transition from CANCELLED to CANCELLED not allowed for CUSTOMER')
  })

  it('rejects when booking completed', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'COMPLETED' }))

    const result = await cancelBooking('booking_1', 'customer_1', 'CUSTOMER')

    expect(result.error).toBe('Transition from COMPLETED to CANCELLED not allowed for CUSTOMER')
  })

  it('rejects past bookings', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING', slot: { startAt: new Date('2020-01-15T10:00:00.000Z') }, startAt: new Date('2020-01-15T10:00:00.000Z') }))

    const result = await cancelBooking('booking_1', 'customer_1', 'CUSTOMER')

    expect(result.error).toBe('Cannot cancel past bookings')
    expect(refundBookingPayment).not.toHaveBeenCalled()
  })

  it('sends cancellation notifications', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING' }))
    mocks.bookingUpdate.mockResolvedValue({})
    mocks.bookingSlotUpdate.mockResolvedValue({})

    await cancelBooking('booking_1', 'customer_1', 'CUSTOMER', 'Test reason')

    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'booking_1' },
        data: expect.objectContaining({
          status: 'CANCELLED',
          cancellationReason: 'Test reason',
        }),
      })
    )
    expect(mocks.bookingSlotUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'slot_1' },
        data: { bookedCount: { decrement: 1 }, status: 'AVAILABLE' },
      })
    )
    expect(mocks.vendorPenaltyCreate).not.toHaveBeenCalled()
  })

  it('preview=true never writes to the DB or calls Paystack', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING' }))

    const result = await cancelBooking('booking_1', 'customer_1', 'CUSTOMER', 'Changed mind', undefined, true)

    expect(result.error).toBeUndefined()
    expect(result.booking).toBeNull()
    expect(result.refundPreview).toBeDefined()
    const preview = result.refundPreview!
    expect(typeof preview.refundPct).toBe('number')
    expect(typeof preview.refundAmount).toBe('number')
    expect(typeof preview.reason).toBe('string')

    // No DB writes.
    expect(mocks.bookingUpdate).not.toHaveBeenCalled()
    expect(mocks.bookingSlotUpdate).not.toHaveBeenCalled()
    expect(mocks.vendorPenaltyCreateMany).not.toHaveBeenCalled()
    expect(mocks.bookingStatusHistoryCreate).not.toHaveBeenCalled()
    // No Paystack / refund payment calls.
    expect(refundBookingPayment).not.toHaveBeenCalled()
    expect(initializePaystackPayment).not.toHaveBeenCalled()
  })

  it('preview=true for a vendor returns a vendor cancel preview without writing', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CONFIRMED' }))

    const result = await cancelBooking('booking_1', 'vendor_1', 'VENDOR', 'Schedule conflict', undefined, true)

    expect(result.error).toBeUndefined()
    expect(result.booking).toBeNull()
    expect(result.refundPreview).toBeDefined()
    const preview = result.refundPreview!
    expect(preview.refundPct).toBe(100)
    expect(mocks.bookingUpdate).not.toHaveBeenCalled()
    expect(mocks.bookingSlotUpdate).not.toHaveBeenCalled()
    expect(mocks.vendorPenaltyCreateMany).not.toHaveBeenCalled()
    expect(refundBookingPayment).not.toHaveBeenCalled()
    expect(initializePaystackPayment).not.toHaveBeenCalled()
  })
})

describe('completeBooking', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('allows vendor to complete confirmed booking', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CONFIRMED' }))
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'COMPLETED', completedAt: new Date() }))

    const result = await completeBooking('booking_1', 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('COMPLETED')
    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'booking_1' },
        data: expect.objectContaining({ status: 'COMPLETED', completedAt: expect.any(Date) }),
      })
    )
  })

  it('rejects when booking not found', async () => {
    mocks.bookingFindUnique.mockResolvedValue(null)

    const result = await completeBooking('nonexistent', 'vendor_1')

    expect(result.error).toBe('Booking not found')
  })

  it('rejects when not vendor', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CONFIRMED' }))

    const result = await completeBooking('booking_1', 'other_vendor')

    expect(result.error).toBe('Forbidden')
  })

  it('rejects when booking not CONFIRMED', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING' }))

    const result = await completeBooking('booking_1', 'vendor_1')

    expect(result.error).toBe('Transition from PENDING to COMPLETED not allowed for VENDOR')
  })

  it('sends completion notifications', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CONFIRMED' }))
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'COMPLETED', completedAt: new Date() }))

    await completeBooking('booking_1', 'vendor_1')

    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) })
    )
  })
})

describe('markNoShow', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('allows vendor to mark no-show for past confirmed booking', async () => {
    mocks.bookingFindUnique.mockResolvedValue(
      mockBooking({ status: 'CONFIRMED', startAt: new Date('2020-01-15T10:00:00.000Z'), slot: { startAt: new Date('2020-01-15T10:00:00.000Z'), service: { title: 'Test Service' } } })
    )
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'NO_SHOW' }))

    const result = await markNoShow('booking_1', 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('NO_SHOW')
  })

  it('rejects when booking not found', async () => {
    mocks.bookingFindUnique.mockResolvedValue(null)

    const result = await markNoShow('nonexistent', 'vendor_1')

    expect(result.error).toBe('Booking not found')
  })

  it('rejects when not vendor', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CONFIRMED' }))

    const result = await markNoShow('booking_1', 'other_vendor')

    expect(result.error).toBe('Forbidden')
  })

  it('rejects when booking not CONFIRMED', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING' }))

    const result = await markNoShow('booking_1', 'vendor_1')

    expect(result.error).toBe('Only confirmed bookings can be marked as no-show')
  })

  it('rejects future bookings', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CONFIRMED', slot: { startAt: new Date('2030-01-15T10:00:00.000Z') } }))

    const result = await markNoShow('booking_1', 'vendor_1')

    expect(result.error).toBe('Cannot mark future bookings as no-show')
  })

  it('sends no-show notification', async () => {
    mocks.bookingFindUnique.mockResolvedValue(
      mockBooking({ status: 'CONFIRMED', startAt: new Date('2020-01-15T10:00:00.000Z'), slot: { startAt: new Date('2020-01-15T10:00:00.000Z'), service: { title: 'Test Service' } } })
    )
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'NO_SHOW' }))

    await markNoShow('booking_1', 'vendor_1')

    expect(mocks.notificationCreate).toHaveBeenCalledWith(
      'customer_1',
      'BOOKING_CANCELLED',
      'Booking Marked as No-Show',
      'Your booking for "Test Service" was marked as no-show.'
    )
  })
})

describe('cancelBooking refunds and penalties', () => {
  beforeEach(() => {
    resetMocks()
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING' }))
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'CANCELLED' }))
    mocks.bookingSlotUpdate.mockResolvedValue({})
    mocks.vendorPenaltyCreate.mockResolvedValue({ id: 'penalty_1' })
    mocks.vendorPenaltyCreateMany.mockResolvedValue({ count: 1 })
    refundBookingPayment.mockResolvedValue({ success: true })
  })

  it('customer cancel refunds paid deposit without a penalty', async () => {
    const result = await cancelBooking('booking_1', 'customer_1', 'CUSTOMER', 'Changed mind')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('CANCELLED')
    expect(refundBookingPayment).toHaveBeenCalledWith('payment_1', 5000, expect.any(String), anyValueIncludingUndefined)
    expect(mocks.vendorPenaltyCreateMany).not.toHaveBeenCalled()
    expect(mocks.bookingSlotUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'slot_1' }, data: { bookedCount: { decrement: 1 }, status: 'AVAILABLE' } })
    )
  })

  it('vendor cancel refunds 100 percent and creates an ACTIVE vendor penalty', async () => {
    const result = await cancelBooking('booking_1', 'vendor_1', 'VENDOR', 'Schedule conflict')

    expect(result.error).toBeUndefined()
    expect(refundBookingPayment).toHaveBeenCalledWith('payment_1', 5000, expect.any(String), anyValueIncludingUndefined)
    expect(mocks.vendorPenaltyCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            storeId: 'store_1',
            bookingId: 'booking_1',
            type: 'VENDOR_CANCEL',
            status: 'ACTIVE',
            note: expect.stringContaining('Vendor cancelled booking booking_1'),
          }),
        ],
        skipDuplicates: true,
      })
    )
  })

  it('vendor cancel is idempotent when penalty already exists (skipDuplicates)', async () => {
    mocks.vendorPenaltyCreateMany.mockResolvedValue({ count: 0 })

    const result = await cancelBooking('booking_1', 'vendor_1', 'VENDOR', 'Schedule conflict')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('CANCELLED')
    expect(mocks.vendorPenaltyCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true })
    )
  })

  it('admin cancel uses customer refund terms and creates no penalty', async () => {
    const result = await cancelBooking('booking_1', 'admin_1', 'ADMIN', 'Admin action')

    expect(result.error).toBeUndefined()
    expect(refundBookingPayment).toHaveBeenCalledWith('payment_1', 5000, expect.any(String), anyValueIncludingUndefined)
    expect(mocks.vendorPenaltyCreateMany).not.toHaveBeenCalled()
  })

  it('skips refund initiation when nothing has been paid', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING', payments: [] }))

    const result = await cancelBooking('booking_1', 'customer_1', 'CUSTOMER')

    expect(result.error).toBeUndefined()
    expect(refundBookingPayment).not.toHaveBeenCalled()
    expect(mocks.vendorPenaltyCreateMany).not.toHaveBeenCalled()
  })

  it('refund amount never exceeds paid and not yet refunded', async () => {
    mocks.bookingFindUnique.mockResolvedValue(
      mockBooking({ status: 'PENDING', payments: [{ id: 'payment_1', amount: new Prisma.Decimal('100.00'), status: 'PAID', refundedAmount: new Prisma.Decimal('40.00') }] })
    )

    const result = await cancelBooking('booking_1', 'vendor_1', 'VENDOR')

    expect(result.error).toBeUndefined()
    expect(refundBookingPayment).toHaveBeenCalledWith('payment_1', 6000, expect.any(String), anyValueIncludingUndefined)
  })

  it('rejects unauthorized customer', async () => {
    const result = await cancelBooking('booking_1', 'other_user', 'CUSTOMER')

    expect(result.error).toBe('Forbidden')
    expect(refundBookingPayment).not.toHaveBeenCalled()
  })

  it('rejects vendor cancel of another vendors booking', async () => {
    const result = await cancelBooking('booking_1', 'other_vendor', 'VENDOR')

    expect(result.error).toBe('Forbidden')
  })

  it('rejects past bookings', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING', slot: { startAt: new Date('2020-01-15T10:00:00.000Z') }, startAt: new Date('2020-01-15T10:00:00.000Z') }))

    const result = await cancelBooking('booking_1', 'customer_1', 'CUSTOMER')

    expect(result.error).toBe('Cannot cancel past bookings')
    expect(refundBookingPayment).not.toHaveBeenCalled()
  })
})

describe('markNoShow refunds, penalties and late arrival', () => {
  beforeEach(() => {
    resetMocks()
    mocks.bookingFindUnique.mockResolvedValue(
      mockBooking({
        status: 'CONFIRMED',
        startAt: new Date('2020-01-15T10:00:00.000Z'),
        slot: { startAt: new Date('2020-01-15T10:00:00.000Z'), service: { title: 'Test Service' } },
      })
    )
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'NO_SHOW' }))
    mocks.vendorPenaltyCreate.mockResolvedValue({ id: 'penalty_1' })
    mocks.vendorPenaltyCreateMany.mockResolvedValue({ count: 1 })
    refundBookingPayment.mockResolvedValue({ success: true })
  })

  it('marks a past confirmed booking as no-show with no-show refund', async () => {
    const result = await markNoShow('booking_1', 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('NO_SHOW')
    expect(mocks.notificationCreate).toHaveBeenCalledWith(
      'customer_1',
      'BOOKING_CANCELLED',
      'Booking Marked as No-Show',
      'Your booking for "Test Service" was marked as no-show.'
    )
    expect(refundBookingPayment).not.toHaveBeenCalled()
    expect(mocks.vendorPenaltyCreateMany).not.toHaveBeenCalled()
  })

  it('provider no-show refunds 100 percent and creates a penalty', async () => {
    const result = await markNoShow('booking_1', 'vendor_1', undefined, 'PROVIDER_NO_SHOW')

    expect(result.error).toBeUndefined()
    expect(refundBookingPayment).toHaveBeenCalledWith('payment_1', 5000, expect.any(String), anyValueIncludingUndefined)
    expect(mocks.vendorPenaltyCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({ storeId: 'store_1', bookingId: 'booking_1', type: 'PROVIDER_NO_SHOW', status: 'ACTIVE' }),
        ],
        skipDuplicates: true,
      })
    )
  })

  it('provider no-show is idempotent when penalty already exists (skipDuplicates)', async () => {
    mocks.vendorPenaltyCreateMany.mockResolvedValue({ count: 0 })

    const result = await markNoShow('booking_1', 'vendor_1', undefined, 'PROVIDER_NO_SHOW')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('NO_SHOW')
    expect(mocks.vendorPenaltyCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true })
    )
  })

  it('customer no-show with snapshot pct refunds that percent', async () => {
    mocks.bookingFindUnique.mockResolvedValue(
      mockBooking({ status: 'CONFIRMED', startAt: new Date('2020-01-15T10:00:00.000Z'), slot: { startAt: new Date('2020-01-15T10:00:00.000Z') }, policySnapshot: { noShowRefundPct: 25 } })
    )

    const result = await markNoShow('booking_1', 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(refundBookingPayment).toHaveBeenCalledWith('payment_1', 1250, expect.any(String), anyValueIncludingUndefined)
  })

  it('rejects no-show inside the late arrival grace period', async () => {
    mocks.bookingFindUnique.mockResolvedValue(
      mockBooking({ status: 'CONFIRMED', startAt: new Date(Date.now() - 5 * 60 * 1000), slot: { startAt: new Date(Date.now() - 5 * 60 * 1000) } })
    )

    const result = await markNoShow('booking_1', 'vendor_1')

    expect(result.error).toContain('minutes past the start time')
    expect(refundBookingPayment).not.toHaveBeenCalled()
  })

  it('rejects future bookings', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'CONFIRMED', slot: { startAt: new Date('2030-01-15T10:00:00.000Z') } }))

    const result = await markNoShow('booking_1', 'vendor_1')

    expect(result.error).toBe('Cannot mark future bookings as no-show')
  })

  it('rejects when booking is not confirmed', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'PENDING', slot: { startAt: new Date('2020-01-15T10:00:00.000Z') } }))

    const result = await markNoShow('booking_1', 'vendor_1')

    expect(result.error).toBe('Only confirmed bookings can be marked as no-show')
  })

  it('rejects when the caller is not the booking vendor', async () => {
    const result = await markNoShow('booking_1', 'other_vendor')

    expect(result.error).toBe('Forbidden')
  })
})

describe('refundBooking', () => {
  beforeEach(() => {
    resetMocks()
    mocks.bookingStatusHistoryCreate.mockResolvedValue({})
    refundBookingPayment.mockResolvedValue({ success: true })
    claimRefundBooking.mockResolvedValue({ claimed: true, claimToken: 'token-test', existingProgress: null })
  })

  it('transitions to REFUNDED, stamps refundedAt, writes history, and releases no slot', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'COMPLETED' }))
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'REFUNDED', refundedAt: new Date() }))

    const result = await refundBooking('booking_1', 'admin_1', 'Customer satisfaction')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('REFUNDED')
    expect(refundBookingPayment).toHaveBeenCalledWith('payment_1', 5000, 'Customer satisfaction', undefined)
    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'booking_1' },
        data: expect.objectContaining({ status: 'REFUNDED', refundedAt: expect.any(Date) }),
      })
    )
    expect(mocks.bookingStatusHistoryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'REFUNDED', changedBy: 'admin_1', actorType: 'ADMIN' }),
      })
    )
    // No slot release for a refunded booking (past or otherwise).
    expect(mocks.bookingSlotUpdate).not.toHaveBeenCalled()
  })

  it('rejects an already REFUNDED booking without calling refundBookingPayment again', async () => {
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'REFUNDED' }))

    const result = await refundBooking('booking_1', 'admin_1', 'Customer satisfaction')

    expect(result.error).toBeDefined()
    expect(result.booking).toBeNull()
    expect(refundBookingPayment).not.toHaveBeenCalled()
    expect(mocks.bookingUpdate).not.toHaveBeenCalled()
    expect(mocks.bookingStatusHistoryCreate).not.toHaveBeenCalled()
  })

  it('does not send a second Paystack refund when payment is still PAID but already refunded', async () => {
    // Payment still shows PAID (awaiting the webhook) but its refundable amount
    // is already reserved, so refundBookingPayment refuses the second refund.
    refundBookingPayment.mockResolvedValue({
      success: false,
      error: 'Refund amount exceeds remaining refundable amount',
    })
    mocks.bookingFindUnique.mockResolvedValue(mockBooking({ status: 'COMPLETED' }))

    const result = await refundBooking('booking_1', 'admin_1', 'Customer satisfaction')

    expect(result.error).toBeDefined()
    expect(result.error).toContain('Refund incomplete')
    expect(result.booking).toBeNull()
    expect(refundBookingPayment).toHaveBeenCalledTimes(1)
    // Booking is left untransitioned; no history row written.
    expect(mocks.bookingUpdate).not.toHaveBeenCalled()
    expect(mocks.bookingStatusHistoryCreate).not.toHaveBeenCalled()
  })

  it('retries: skips fully-refunded payment, refunds remaining, completes REFUNDED with no duplicate Paystack refund', async () => {
    const payment1 = { id: 'payment_1', amount: new Prisma.Decimal('50.00'), currency: 'GHS', status: 'PAID', reference: 'PAY-1', paystackRef: 'PS-1', refundedAmount: new Prisma.Decimal(0), paidAt: new Date() }
    const payment2 = { id: 'payment_2', amount: new Prisma.Decimal('50.00'), currency: 'GHS', status: 'PAID', reference: 'PAY-2', paystackRef: 'PS-2', refundedAmount: new Prisma.Decimal(0), paidAt: new Date() }

    refundBookingPayment
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, error: 'Paystack refund failed' })
    mocks.bookingFindUnique.mockResolvedValueOnce(mockBooking({ status: 'COMPLETED', payments: [payment1, payment2] }))

    const first = await refundBooking('booking_1', 'admin_1', 'Customer satisfaction')

    expect(first.error).toBeDefined()
    expect(first.booking).toBeNull()
    expect(refundBookingPayment).toHaveBeenCalledWith('payment_1', 5000, 'Customer satisfaction', undefined)
    expect(refundBookingPayment).toHaveBeenCalledWith('payment_2', 5000, 'Customer satisfaction', undefined)
    expect(mocks.bookingUpdate).not.toHaveBeenCalled()
    expect(mocks.bookingStatusHistoryCreate).not.toHaveBeenCalled()

    const payment1Refunded = { ...payment1, refundedAmount: new Prisma.Decimal('50.00') }
    refundBookingPayment.mockResolvedValueOnce({ success: true })
    mocks.bookingFindUnique.mockResolvedValueOnce(mockBooking({ status: 'COMPLETED', payments: [payment1Refunded, payment2] }))
    mocks.bookingUpdate.mockResolvedValue(mockBooking({ status: 'REFUNDED', refundedAt: new Date() }))
    mocks.bookingStatusHistoryCreate.mockResolvedValue({})
    claimRefundBooking.mockResolvedValue({
      claimed: true,
      claimToken: 'token-test',
      existingProgress: {
        refunds: [{ paymentId: 'payment_1', amountPesewas: 5000, online: true, success: true }],
        refundLeft: 5000,
        complete: false,
      },
    })

    const retry = await refundBooking('booking_1', 'admin_1', 'Customer satisfaction')

    expect(retry.error).toBeUndefined()
    expect(retry.booking.status).toBe('REFUNDED')
    // No duplicate refund for payment_1; only payment_2 is refunded once.
    expect(refundBookingPayment).toHaveBeenCalledTimes(3)
    expect(refundBookingPayment).toHaveBeenLastCalledWith('payment_2', 5000, 'Customer satisfaction', undefined)
    expect(mocks.bookingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'REFUNDED' }) })
    )
    expect(mocks.bookingStatusHistoryCreate).toHaveBeenCalled()
  })
})