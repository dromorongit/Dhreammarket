import { describe, it, expect, vi, beforeEach, beforeAll, type MockedFunction } from 'vitest'
import { Prisma } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  bookingSlotFindUnique: vi.fn(),
  bookingFindFirst: vi.fn(),
  bookingCreate: vi.fn(),
  bookingSlotUpdate: vi.fn(),
  serviceFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  vendorPenaltyCreate: vi.fn(),
  vendorPenaltyCreateMany: vi.fn(),
  vendorPenaltyCount: vi.fn(),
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
    },
    service: { findUnique: mocks.serviceFindUnique },
    user: { findUnique: mocks.userFindUnique },
    vendorPenalty: { create: mocks.vendorPenaltyCreate, createMany: mocks.vendorPenaltyCreateMany, count: mocks.vendorPenaltyCount },
    $transaction: vi.fn(async (fn: any) => {
      const tx = {
        booking: { create: mocks.bookingCreate, update: mocks.bookingSlotUpdate },
        bookingSlot: { update: mocks.bookingSlotUpdate, findUnique: mocks.bookingSlotFindUnique },
        bookingStatusHistory: { create: vi.fn() },
        $executeRaw: vi.fn(),
      }
      return fn(tx)
    }),
  }),
}))

vi.mock('@/lib/paystack', () => ({
  initializePaystackPayment: vi.fn(),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
  NotificationType: {
    BOOKING_CREATED: 'BOOKING_CREATED',
    BOOKING_CONFIRMED: 'BOOKING_CONFIRMED',
  },
}))

vi.mock('@/lib/logger', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

let createBooking: typeof import('./bookings').createBooking
let initializePaystackPayment: MockedFunction<typeof import('@/lib/paystack').initializePaystackPayment>

beforeAll(async () => {
  const bookingsMod = await import('./bookings')
  createBooking = bookingsMod.createBooking
  const paystackMod = await import('@/lib/paystack')
  initializePaystackPayment = vi.mocked(paystackMod.initializePaystackPayment)
})

function resetMocks() {
  vi.clearAllMocks()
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
  } as any
}

beforeEach(() => {
  resetMocks()
  mocks.bookingSlotFindUnique
    .mockResolvedValueOnce(mockSlot())
    .mockResolvedValue({ bookedCount: 1, capacity: 2 })
  mocks.bookingFindFirst.mockResolvedValue(null)
  mocks.bookingCreate.mockResolvedValue({ id: 'booking_1' })
  mocks.bookingSlotUpdate.mockResolvedValue({})
  mocks.serviceFindUnique.mockResolvedValue({
    depositAmount: new Prisma.Decimal(0),
    bookingMode: 'INSTANT',
    bookingEnabled: true,
    category: null,
  })
  mocks.userFindUnique.mockResolvedValue({ email: 'customer@test.com' })
  mocks.vendorPenaltyCount.mockResolvedValue(0)
  mocks.vendorPenaltyCreateMany.mockResolvedValue({ count: 1 })
  initializePaystackPayment.mockResolvedValue({
    status: true,
    message: 'ok',
    data: { authorization_url: 'https://paystack.com/pay/abc', reference: 'PS-abc', access_code: 'ACC-abc' },
  })
})

describe('createBooking sourceProductId ref tracking', () => {
  it('stores sourceProductId when a product ref is provided', async () => {
    await createBooking({
      slotId: 'slot_1',
      customerId: 'customer_1',
      quantity: 1,
      sourceProductId: 'product_1',
    })

    const createCall = mocks.bookingCreate.mock.calls[0]?.[0]
    expect(createCall.data).toMatchObject({ sourceProductId: 'product_1' })
  })

  it('stores null sourceProductId when no ref is provided', async () => {
    await createBooking({
      slotId: 'slot_1',
      customerId: 'customer_1',
      quantity: 1,
    })

    const createCall = mocks.bookingCreate.mock.calls[0]?.[0]
    expect(createCall.data.sourceProductId).toBeNull()
  })
})
