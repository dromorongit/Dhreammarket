import { describe, it, expect, vi, beforeEach, type MockedFunction } from 'vitest'
import { Prisma } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  storeFindUnique: vi.fn(),
  serviceFindUnique: vi.fn(),
  userFindFirst: vi.fn(),
  bookingSlotFindFirst: vi.fn(),
  bookingSlotCreate: vi.fn(),
  bookingSlotFindUnique: vi.fn(),
  bookingSlotUpdate: vi.fn(),
  bookingCreate: vi.fn(),
  bookingFindFirst: vi.fn(),
  bookingStatusHistoryCreate: vi.fn(),
  bookingPaymentCreate: vi.fn(),
  bookingPaymentFindUnique: vi.fn(),
  bookingPaymentUpdate: vi.fn(),
  bookingFindMany: vi.fn(),
  vendorPayoutFindMany: vi.fn(),
  auditLogCreate: vi.fn(),
  notificationCreate: vi.fn(),
  executeRaw: vi.fn(),
  getVendorContextMock: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    store: { findUnique: mocks.storeFindUnique },
    service: { findUnique: mocks.serviceFindUnique },
    user: { findFirst: mocks.userFindFirst },
    bookingSlot: {
      findFirst: mocks.bookingSlotFindFirst,
      create: mocks.bookingSlotCreate,
      findUnique: mocks.bookingSlotFindUnique,
      update: mocks.bookingSlotUpdate,
    },
    booking: {
      create: mocks.bookingCreate,
      findFirst: mocks.bookingFindFirst,
      findMany: mocks.bookingFindMany,
    },
    vendorPayout: { findMany: mocks.vendorPayoutFindMany },
    bookingPayment: {
      create: mocks.bookingPaymentCreate,
      findUnique: mocks.bookingPaymentFindUnique,
      update: mocks.bookingPaymentUpdate,
    },
    auditLog: { create: mocks.auditLogCreate },
    notification: { create: mocks.notificationCreate },
    $transaction: vi.fn(async (fn: any) => {
      const tx = {
        store: { findUnique: mocks.storeFindUnique },
        service: { findUnique: mocks.serviceFindUnique },
        bookingSlot: {
          findFirst: mocks.bookingSlotFindFirst,
          create: mocks.bookingSlotCreate,
          findUnique: mocks.bookingSlotFindUnique,
          update: mocks.bookingSlotUpdate,
        },
        booking: { create: mocks.bookingCreate, findFirst: mocks.bookingFindFirst },
        bookingStatusHistory: { create: mocks.bookingStatusHistoryCreate },
        bookingPayment: { create: mocks.bookingPaymentCreate, update: mocks.bookingPaymentUpdate },
        $queryRaw: mocks.executeRaw,
        $executeRaw: mocks.executeRaw,
      }
      return fn(tx)
    }),
  }),
}))

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: mocks.auditLogCreate,
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: mocks.notificationCreate,
  NotificationType: {
    BOOKING_CREATED: 'BOOKING_CREATED',
    BOOKING_CONFIRMED: 'BOOKING_CONFIRMED',
    BOOKING_CANCELLED: 'BOOKING_CANCELLED',
  },
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

vi.mock('@/lib/logger', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
}))

vi.mock('@/lib/phone', () => ({
  normalizeGhanaPhoneNumber: vi.fn((phone: string | null | undefined) => phone),
}))

vi.mock('./deposit', () => ({
  buildPolicySnapshot: vi.fn(() => ({
    depositType: 'NONE',
    depositAmount: '0',
    depositPct: 0,
    serviceDepositAmount: '0',
    bookingMode: 'INSTANT',
    calculatedAt: new Date().toISOString(),
  })),
}))

vi.mock('./vendor-context', () => ({
  getVendorContext: mocks.getVendorContextMock,
}))

vi.mock('@/lib/paystack', () => ({
  createPaystackRefund: vi.fn(),
}))

vi.mock('@/lib/revenue', () => ({
  getCommissionRate: vi.fn().mockResolvedValue(0.1),
}))

const FUTURE_START = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
const FUTURE_END = new Date(FUTURE_START.getTime() + 60 * 60 * 1000)

function mockService(overrides: Record<string, unknown> = {}) {
  return {
    id: 'service_1',
    title: 'Test Service',
    startingPrice: new Prisma.Decimal('50.00'),
    durationMins: 60,
    isActive: true,
    status: 'PUBLISHED',
    depositAmount: new Prisma.Decimal(0),
    bookingMode: 'INSTANT',
    category: { policy: { depositPct: 0 } },
    store: { id: 'store_1', userId: 'vendor_1' },
    ...overrides,
  } as any
}

function mockSlot(overrides: Record<string, unknown> = {}) {
  return {
    id: 'slot_1',
    serviceId: 'service_1',
    vendorId: 'vendor_1',
    storeId: 'store_1',
    startAt: FUTURE_START,
    endAt: FUTURE_END,
    capacity: 1,
    bookedCount: 0,
    price: new Prisma.Decimal('50.00'),
    currency: 'GHS',
    status: 'AVAILABLE',
    ...overrides,
  } as any
}

let createManualBooking: typeof import('./manual-booking').createManualBooking
let buildPolicySnapshot: MockedFunction<typeof import('./deposit').buildPolicySnapshot>
let createAuditLog: MockedFunction<typeof import('@/lib/audit-log').createAuditLog>
let createNotification: MockedFunction<typeof import('@/lib/notifications').createNotification>
let createPaystackRefund: MockedFunction<typeof import('@/lib/paystack').createPaystackRefund>

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.vendorPayoutFindMany.mockResolvedValue([])

  mocks.getVendorContextMock.mockResolvedValue({ userId: 'vendor_1', storeId: 'store_1' })
  mocks.storeFindUnique.mockResolvedValue({ id: 'store_1', userId: 'vendor_1' })
  mocks.serviceFindUnique.mockResolvedValue(mockService())
  mocks.userFindFirst.mockResolvedValue(null)
  mocks.bookingSlotFindFirst.mockResolvedValue(null)
  mocks.bookingSlotCreate.mockResolvedValue(mockSlot())
  mocks.bookingSlotFindUnique.mockResolvedValue({ bookedCount: 1, capacity: 1 })
  mocks.bookingSlotUpdate.mockResolvedValue({})
  mocks.bookingCreate.mockResolvedValue({ id: 'booking_1', serviceId: 'service_1', vendorId: 'vendor_1', storeId: 'store_1', customerId: null, status: 'CONFIRMED', source: 'WALK_IN' })
  mocks.bookingFindFirst.mockResolvedValue(null)
  mocks.bookingStatusHistoryCreate.mockResolvedValue({})
  mocks.bookingPaymentCreate.mockResolvedValue({
    id: 'payment_1', bookingId: 'booking_1', type: 'DEPOSIT', amount: new Prisma.Decimal('75.50'),
    currency: 'GHS', status: 'PAID', reference: 'OFFLINE_booking_1', paystackRef: null, method: 'OFFLINE',
    paidAt: new Date(), refundedAmount: new Prisma.Decimal(0),
  })
  mocks.executeRaw.mockResolvedValue(1)
  mocks.auditLogCreate.mockResolvedValue(undefined)
  mocks.notificationCreate.mockResolvedValue(undefined)
  mocks.bookingFindMany.mockResolvedValue([])

  const mod = await import('./manual-booking')
  createManualBooking = mod.createManualBooking
  const depositMod = await import('./deposit')
  buildPolicySnapshot = vi.mocked(depositMod.buildPolicySnapshot)
  const auditMod = await import('@/lib/audit-log')
  createAuditLog = vi.mocked(auditMod.createAuditLog)
  const notifMod = await import('@/lib/notifications')
  createNotification = vi.mocked(notifMod.createNotification)
  const psMod = await import('@/lib/paystack')
  createPaystackRefund = vi.mocked(psMod.createPaystackRefund)
})

const baseInput = {
  serviceId: 'service_1',
  startAt: FUTURE_START.toISOString(),
  guestName: 'Jane Doe',
  guestPhone: '0242222222',
  source: 'WALK_IN' as const,
}

describe('createManualBooking', () => {
  it('rejects when the vendor has no store (vendor authorization)', async () => {
    mocks.getVendorContextMock.mockResolvedValue(null)

    const result = await createManualBooking({ ...baseInput }, 'vendor_1')

    expect(result.error).toBe('Forbidden: no store found for this vendor')
    expect(result.booking).toBeNull()
    expect(result.payment).toBeNull()
  })

  it('creates a confirmed manual booking reusing an existing open slot', async () => {
    const existingSlot = mockSlot({ id: 'slot_existing', bookedCount: 0 })
    mocks.bookingSlotFindFirst
      .mockResolvedValueOnce(existingSlot) // reuse lookup
      .mockResolvedValueOnce(null) // overlap slot
    mocks.bookingFindFirst.mockResolvedValue(null)

    const result = await createManualBooking({ ...baseInput, amountPaidOffline: 0 }, 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(result.booking.status).toBe('CONFIRMED')
    expect(result.booking.source).toBe('WALK_IN')
    expect(result.payment).toBeNull()
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
    expect(mocks.executeRaw.mock.calls[0][1]).toBe('slot_existing')
  })

  it('creates a capacity-1 slot when no open slot exists for the time', async () => {
    mocks.bookingSlotFindFirst
      .mockResolvedValueOnce(null) // reuse lookup: none
      .mockResolvedValueOnce(null) // overlap slot
    mocks.bookingFindFirst.mockResolvedValue(null)

    const result = await createManualBooking({ ...baseInput }, 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(mocks.bookingSlotCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          serviceId: 'service_1',
          vendorId: 'vendor_1',
          storeId: 'store_1',
          startAt: FUTURE_START,
          capacity: 1,
          status: 'AVAILABLE',
        }),
      }),
    )
    expect(mocks.executeRaw).toHaveBeenCalled()
  })

  it('rejects overlap with an existing slot unless override is true', async () => {
    mocks.bookingSlotFindFirst
      .mockResolvedValueOnce(null) // reuse lookup: none
      .mockResolvedValueOnce(mockSlot({ id: 'slot_overlap' })) // overlap slot
    mocks.bookingFindFirst.mockResolvedValue(null)

    const result = await createManualBooking({ ...baseInput, override: false }, 'vendor_1')

    expect(result.error).toBe('A slot or booking already exists for this time range')
    expect(result.booking).toBeNull()
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
    expect(mocks.executeRaw).not.toHaveBeenCalled()
  })

  it('rejects overlap with an existing booking unless override is true', async () => {
    mocks.bookingSlotFindFirst
      .mockResolvedValueOnce(null) // reuse lookup: none
      .mockResolvedValueOnce(null) // overlap slot
    mocks.bookingFindFirst.mockResolvedValue({ id: 'booking_overlap', status: 'CONFIRMED' })

    const result = await createManualBooking({ ...baseInput, override: false }, 'vendor_1')

    expect(result.error).toBe('A slot or booking already exists for this time range')
    expect(result.booking).toBeNull()
  })

  it('allows override and logs who overrode via audit log', async () => {
    mocks.bookingSlotFindFirst
      .mockResolvedValueOnce(null) // reuse lookup: none
      .mockResolvedValueOnce(mockSlot({ id: 'slot_overlap' })) // overlap slot
    mocks.bookingFindFirst.mockResolvedValue(null)

    const result = await createManualBooking({ ...baseInput, override: true }, 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'vendor_1',
        userRole: 'VENDOR',
        action: 'MANUAL_BOOKING_OVERRIDE',
        entityType: 'BOOKING',
      }),
    )
  })

  it('looks up an existing customer by phone and attaches customerId', async () => {
    mocks.bookingSlotFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
    mocks.bookingFindFirst.mockResolvedValue(null)
    mocks.userFindFirst.mockResolvedValue({ id: 'customer_42' })

    const result = await createManualBooking({ ...baseInput }, 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(mocks.userFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ role: 'CUSTOMER' }) }),
    )
    const createArg = mocks.bookingCreate.mock.calls[mocks.bookingCreate.mock.calls.length - 1]?.[0]
    expect(createArg?.data?.customerId).toBe('customer_42')
  })

  it('looks up an existing customer by email and attaches customerId', async () => {
    mocks.bookingSlotFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
    mocks.bookingFindFirst.mockResolvedValue(null)
    mocks.userFindFirst.mockResolvedValue({ id: 'customer_email' })

    const result = await createManualBooking({ ...baseInput, guestEmail: 'jane@example.com' }, 'vendor_1')

    expect(result.error).toBeUndefined()
    const createArg = mocks.bookingCreate.mock.calls[mocks.bookingCreate.mock.calls.length - 1]?.[0]
    expect(createArg?.data?.customerId).toBe('customer_email')
  })

  it('records an offline payment with reference OFFLINE_<id>, method OFFLINE, no Paystack ref', async () => {
    mocks.bookingSlotFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
    mocks.bookingFindFirst.mockResolvedValue(null)

    const result = await createManualBooking({ ...baseInput, amountPaidOffline: 75.5 }, 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(mocks.bookingPaymentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          bookingId: 'booking_1',
          type: 'DEPOSIT',
          status: 'PAID',
          reference: 'OFFLINE_booking_1',
          paystackRef: null,
          method: 'OFFLINE',
          paidAt: expect.any(Date),
        }),
      }),
    )
    expect(result.payment.method).toBe('OFFLINE')
    expect(result.payment.paystackRef).toBeNull()
  })

  it('records no payment when amountPaidOffline is zero', async () => {
    mocks.bookingSlotFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
    mocks.bookingFindFirst.mockResolvedValue(null)

    const result = await createManualBooking({ ...baseInput, amountPaidOffline: 0 }, 'vendor_1')

    expect(result.error).toBeUndefined()
    expect(mocks.bookingPaymentCreate).not.toHaveBeenCalled()
    expect(result.payment).toBeNull()
  })

  it('rejects past slots', async () => {
    const past = new Date(Date.now() - 60 * 60 * 1000)
    const result = await createManualBooking({ ...baseInput, startAt: past.toISOString() }, 'vendor_1')
    expect(result.error).toBe('Cannot book past slots')
  })

  it('rejects when service is not found', async () => {
    mocks.serviceFindUnique.mockResolvedValue(null)
    const result = await createManualBooking({ ...baseInput }, 'vendor_1')
    expect(result.error).toBe('Service not found')
  })

  it('rejects when service does not belong to the vendor store', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({ store: { id: 'other_store', userId: 'other_vendor' } }))
    const result = await createManualBooking({ ...baseInput }, 'vendor_1')
    expect(result.error).toBe('Service does not belong to your store')
  })
})

describe('offline payment excluded from platform payouts', () => {
  it('only considers ONLINE source bookings, excluding WALK_IN/WHATSAPP manual bookings', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')

    const bookings = await getPayoutEligibleBookings('vendor_1')

    const whereArg = mocks.bookingFindMany.mock.calls[0]?.[0]
    expect(whereArg.where.source).toBe('ONLINE')
    expect(bookings).toEqual([])
  })
})

describe('platform payouts with refunds', () => {
  beforeEach(() => {
    mocks.bookingFindMany.mockResolvedValue([])
  })

  it('pays the vendor only the unrefunded share less the fee for a resolved split dispute', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')

    const completedAt = new Date('2020-01-01T00:00:00Z')
    const booking = {
      id: 'booking_1',
      storeId: 'store_1',
      vendorId: 'vendor_1',
      totalAmount: new Prisma.Decimal('100.00'),
      currency: 'GHS',
      source: 'ONLINE',
      status: 'COMPLETED',
      completedAt,
      dispute: { status: 'RESOLVED' },
      payments: [
        {
          id: 'payment_1',
          status: 'PAID',
          amount: new Prisma.Decimal('100.00'),
          currency: 'GHS',
          paystackRef: 'PS-1',
          refundedAmount: new Prisma.Decimal('30.00'),
        },
      ],
    }
    mocks.bookingFindMany.mockResolvedValue([booking])

    const bookings = await getPayoutEligibleBookings('vendor_1')

    const whereArg = mocks.bookingFindMany.mock.calls[0]?.[0]
    expect(whereArg.where.payments).toBeUndefined()
    expect(bookings).toHaveLength(1)
    expect(bookings[0].payoutPesewas).toBe(6300)
    expect(bookings[0].onlinePaidPesewas).toBe(10000)
    expect(bookings[0].refundedPesewas).toBe(3000)
    expect(bookings[0].platformFeePesewas).toBe(700)
  })

  it('pays zero for a fully refunded booking', async () => {
    const { getPayoutEligibleBookings } = await import('./payouts')

    const completedAt = new Date('2020-01-01T00:00:00Z')
    const booking = {
      id: 'booking_2',
      storeId: 'store_1',
      vendorId: 'vendor_1',
      totalAmount: new Prisma.Decimal('100.00'),
      currency: 'GHS',
      source: 'ONLINE',
      status: 'COMPLETED',
      completedAt,
      dispute: { status: 'RESOLVED' },
      payments: [
        {
          id: 'payment_2',
          status: 'PAID',
          amount: new Prisma.Decimal('100.00'),
          currency: 'GHS',
          paystackRef: 'PS-2',
          refundedAmount: new Prisma.Decimal('100.00'),
        },
      ],
    }
    mocks.bookingFindMany.mockResolvedValue([booking])

    const bookings = await getPayoutEligibleBookings('vendor_1')

    expect(bookings).toHaveLength(1)
    expect(bookings[0].payoutPesewas).toBe(0)
    expect(bookings[0].onlinePaidPesewas).toBe(10000)
    expect(bookings[0].refundedPesewas).toBe(10000)
  })
})

describe('offline refund does not call Paystack', () => {
  it('refunds an offline payment without calling Paystack', async () => {
    const { refundBookingPayment } = await import('./payments')

    const payment = {
      id: 'payment_offline',
      status: 'PAID',
      amount: new Prisma.Decimal('75.50'),
      currency: 'GHS',
      paystackRef: null,
      refundedAmount: new Prisma.Decimal(0),
      booking: { id: 'booking_1', customerId: 'customer_1', slot: { service: { title: 'S' } } },
    }
    mocks.bookingPaymentFindUnique.mockResolvedValue(payment)
    mocks.bookingPaymentUpdate.mockResolvedValue({})
    mocks.executeRaw.mockResolvedValue([{ id: 'payment_offline' }])

    const result = await refundBookingPayment('payment_offline', 7550, 'Customer request')

    expect(result.success).toBe(true)
    expect(createPaystackRefund).not.toHaveBeenCalled()
  })
})
