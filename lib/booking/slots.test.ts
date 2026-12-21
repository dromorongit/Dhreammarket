import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { Prisma } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  serviceFindUnique: vi.fn(),
  bookingSlotFindFirst: vi.fn(),
  bookingSlotCreate: vi.fn(),
  bookingSlotFindMany: vi.fn(),
  bookingSlotCount: vi.fn(),
  bookingSlotFindUnique: vi.fn(),
  bookingSlotUpdate: vi.fn(),
  bookingSlotUpdateMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    service: { findUnique: mocks.serviceFindUnique },
    bookingSlot: {
      findFirst: mocks.bookingSlotFindFirst,
      create: mocks.bookingSlotCreate,
      findMany: mocks.bookingSlotFindMany,
      count: mocks.bookingSlotCount,
      findUnique: mocks.bookingSlotFindUnique,
      update: mocks.bookingSlotUpdate,
      updateMany: mocks.bookingSlotUpdateMany,
    },
  }),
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

let createBookingSlot: typeof import('./slots').createBookingSlot
let getBookingSlots: typeof import('./slots').getBookingSlots
let getBookingSlotById: typeof import('./slots').getBookingSlotById
let updateBookingSlot: typeof import('./slots').updateBookingSlot
let cancelBookingSlot: typeof import('./slots').cancelBookingSlot
let getAvailableSlots: typeof import('./slots').getAvailableSlots
let markPastSlots: typeof import('./slots').markPastSlots

beforeAll(async () => {
  const mod = await import('./slots')
  createBookingSlot = mod.createBookingSlot
  getBookingSlots = mod.getBookingSlots
  getBookingSlotById = mod.getBookingSlotById
  updateBookingSlot = mod.updateBookingSlot
  cancelBookingSlot = mod.cancelBookingSlot
  getAvailableSlots = mod.getAvailableSlots
  markPastSlots = mod.markPastSlots
})

function resetMocks() {
  vi.clearAllMocks()
  logger.errors.length = 0
  logger.infos.length = 0
}

function mockService(overrides: Record<string, unknown> = {}) {
  return {
    id: 'service_1',
    vendorId: 'vendor_1',
    store: { id: 'store_1', userId: 'vendor_1' },
    isActive: true,
    status: 'PUBLISHED',
    ...overrides,
  }
}

const FUTURE_DATE = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days from now
const FUTURE_DATE_END = new Date(FUTURE_DATE.getTime() + 60 * 60 * 1000) // 1 hour later

function mockSlot(overrides: Record<string, unknown> = {}) {
  return {
    id: 'slot_1',
    serviceId: 'service_1',
    vendorId: 'vendor_1',
    storeId: 'store_1',
    startAt: FUTURE_DATE,
    endAt: FUTURE_DATE_END,
    capacity: 2,
    bookedCount: 0,
    price: new Prisma.Decimal(5000),
    currency: 'GHS',
    status: 'AVAILABLE',
    recurrenceRule: null,
    recurrenceEndAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

describe('createBookingSlot', () => {
  beforeEach(() => {
    resetMocks()
    mocks.serviceFindUnique.mockResolvedValue(mockService())
    mocks.bookingSlotFindFirst.mockResolvedValue(null)
  })

  it('creates a slot successfully', async () => {
    const newSlot = mockSlot({ id: 'new_slot_1' })
    mocks.bookingSlotCreate.mockResolvedValue({
      ...newSlot,
      service: { id: 'service_1', title: 'Test Service', slug: 'test-service' },
      store: { id: 'store_1', name: 'Test Store', slug: 'test-store' },
    })

    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: FUTURE_DATE,
      endAt: FUTURE_DATE_END,
      capacity: 2,
      price: new Prisma.Decimal(5000),
      currency: 'GHS',
    })

    expect(result.error).toBeUndefined()
    expect(result.slot).toBeDefined()
    expect(result.slot.id).toBe('new_slot_1')
    expect(mocks.bookingSlotCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          serviceId: 'service_1',
          vendorId: 'vendor_1',
          storeId: 'store_1',
          capacity: 2,
          price: new Prisma.Decimal('50.00'),
          currency: 'GHS',
          status: 'AVAILABLE',
        }),
      })
    )
  })

  it('rejects when startAt >= endAt', async () => {
    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: new Date('2025-01-15T11:00:00.000Z'),
      endAt: new Date('2025-01-15T10:00:00.000Z'),
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBe('Start time must be before end time')
    expect(result.slot).toBeNull()
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects duration less than 15 minutes', async () => {
    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: new Date('2025-01-15T10:00:00.000Z'),
      endAt: new Date('2025-01-15T10:10:00.000Z'),
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBe('Slot duration must be at least 15 minutes')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects duration exceeding 8 hours', async () => {
    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: new Date('2025-01-15T10:00:00.000Z'),
      endAt: new Date('2025-01-15T19:00:00.000Z'),
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBe('Slot duration cannot exceed 8 hours')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects price below minimum', async () => {
    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: new Date('2025-01-15T10:00:00.000Z'),
      endAt: new Date('2025-01-15T11:00:00.000Z'),
      price: new Prisma.Decimal('0.50'),
    })

    expect(result.error).toBe('Slot price must be at least 100 pesewas')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects capacity < 1', async () => {
    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: FUTURE_DATE,
      endAt: FUTURE_DATE_END,
      price: new Prisma.Decimal(5000),
      capacity: 0,
    })

    expect(result.error).toBe('Capacity must be at least 1')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects past start time', async () => {
    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: new Date('2020-01-15T10:00:00.000Z'),
      endAt: new Date('2020-01-15T11:00:00.000Z'),
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBe('Cannot create slots in the past')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects when service not found', async () => {
    mocks.serviceFindUnique.mockResolvedValue(null)

    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: FUTURE_DATE,
      endAt: FUTURE_DATE_END,
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBe('Service not found')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects when service is not active', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({ isActive: false }))

    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: FUTURE_DATE,
      endAt: FUTURE_DATE_END,
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBe('Service is not available for booking')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects when vendor does not own service', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({ store: { id: 'store_1', userId: 'other_vendor' } }))

    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: FUTURE_DATE,
      endAt: FUTURE_DATE_END,
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBe('Service does not belong to this vendor')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects when store does not match service', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({ store: { id: 'other_store', userId: 'vendor_1' } }))

    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: FUTURE_DATE,
      endAt: FUTURE_DATE_END,
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBe('Service does not belong to this store')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('rejects overlapping slot', async () => {
    mocks.bookingSlotFindFirst.mockResolvedValue(mockSlot({ id: 'existing_slot' }))

    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: FUTURE_DATE,
      endAt: FUTURE_DATE_END,
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBe('A slot already exists for this time range')
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalled()
  })

  it('defaults capacity to 1 and currency to GHS', async () => {
    const newSlot = mockSlot({ id: 'new_slot_1', capacity: 1, currency: 'GHS' })
    mocks.bookingSlotCreate.mockResolvedValue({
      ...newSlot,
      service: { id: 'service_1', title: 'Test Service', slug: 'test-service' },
      store: { id: 'store_1', name: 'Test Store', slug: 'test-store' },
    })

    const result = await createBookingSlot({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      startAt: FUTURE_DATE,
      endAt: FUTURE_DATE_END,
      price: new Prisma.Decimal(5000),
    })

    expect(result.error).toBeUndefined()
    expect(mocks.bookingSlotCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          capacity: 1,
          currency: 'GHS',
        }),
      })
    )
  })
})

describe('getBookingSlots', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('fetches slots with filters', async () => {
    const slots = [mockSlot({ id: 'slot_1' }), mockSlot({ id: 'slot_2' })]
    mocks.bookingSlotFindMany.mockResolvedValue(slots)
    mocks.bookingSlotCount.mockResolvedValue(2)

    const result = await getBookingSlots({
      serviceId: 'service_1',
      vendorId: 'vendor_1',
      storeId: 'store_1',
      status: ['AVAILABLE'],
      startAtFrom: new Date('2025-01-01'),
      startAtTo: new Date('2025-12-31'),
      page: 1,
      limit: 20,
    })

    expect(result.slots).toHaveLength(2)
    expect(result.total).toBe(2)
    expect(result.totalPages).toBe(1)
    expect(mocks.bookingSlotFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          serviceId: 'service_1',
          vendorId: 'vendor_1',
          storeId: 'store_1',
          status: { in: ['AVAILABLE'] },
          startAt: { gte: new Date('2025-01-01'), lte: new Date('2025-12-31') },
        }),
        skip: 0,
        take: 20,
        orderBy: { startAt: 'asc' },
      })
    )
  })

  it('handles pagination correctly', async () => {
    mocks.bookingSlotFindMany.mockResolvedValue([mockSlot({ id: 'slot_1' })])
    mocks.bookingSlotCount.mockResolvedValue(25)

    const result = await getBookingSlots({ page: 2, limit: 10 })

    expect(result.totalPages).toBe(3)
    expect(mocks.bookingSlotFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 10 })
    )
  })
})

describe('getBookingSlotById', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('fetches slot with relations', async () => {
    const slot = mockSlot({ id: 'slot_1' })
    mocks.bookingSlotFindUnique.mockResolvedValue({
      ...slot,
      service: { id: 'service_1', title: 'Test Service', slug: 'test-service', description: 'Desc', thumbnail: null, vendorId: 'vendor_1', categoryId: 'cat_1' },
      store: { id: 'store_1', name: 'Test Store', slug: 'test-store', isVerified: true },
      vendor: { id: 'vendor_1', email: 'vendor@test.com', profile: { firstName: 'John', lastName: 'Doe', avatar: null } },
    })

    const result = await getBookingSlotById('slot_1')

    expect(result).toBeDefined()
    expect(result.id).toBe('slot_1')
    expect(mocks.bookingSlotFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'slot_1' } })
    )
  })

  it('returns null when not found', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(null)

    const result = await getBookingSlotById('nonexistent')

    expect(result).toBeNull()
  })
})

describe('updateBookingSlot', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('updates slot successfully', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue({
      ...mockSlot({ id: 'slot_1', capacity: 2, bookedCount: 1 }),
      serviceId: 'service_1',
    })
    mocks.bookingSlotFindFirst.mockResolvedValue(null)
    mocks.bookingSlotUpdate.mockResolvedValue(mockSlot({ id: 'slot_1', capacity: 3 }))

    const result = await updateBookingSlot('slot_1', 'vendor_1', { capacity: 3 })

    expect(result.error).toBeUndefined()
    expect(result.slot.capacity).toBe(3)
  })

  it('rejects when slot not found', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(null)

    const result = await updateBookingSlot('nonexistent', 'vendor_1', { capacity: 3 })

    expect(result.error).toBe('Slot not found')
  })

  it('rejects when vendor does not own slot', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ vendorId: 'other_vendor' }))

    const result = await updateBookingSlot('slot_1', 'vendor_1', { capacity: 3 })

    expect(result.error).toBe('Forbidden')
  })

  it('rejects when slot is PAST or CANCELLED', async () => {
    for (const status of ['PAST', 'CANCELLED']) {
      resetMocks()
      mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ status: status as any }))

      const result = await updateBookingSlot('slot_1', 'vendor_1', { capacity: 3 })
      expect(result.error).toBe('Cannot modify past or cancelled slots')
    }
  })

  it('rejects capacity less than booked count', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ capacity: 5, bookedCount: 3 }))

    const result = await updateBookingSlot('slot_1', 'vendor_1', { capacity: 2 })

    expect(result.error).toBe('Capacity cannot be less than booked count (3)')
  })

  it('rejects overlapping slot on time change', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ serviceId: 'service_1' }))
    mocks.bookingSlotFindFirst.mockResolvedValue(mockSlot({ id: 'other_slot' }))

    const result = await updateBookingSlot('slot_1', 'vendor_1', {
      startAt: FUTURE_DATE,
      endAt: FUTURE_DATE_END,
    })

    expect(result.error).toBe('Another slot exists for this time range')
  })

  it('rejects price below minimum', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({}))

    const result = await updateBookingSlot('slot_1', 'vendor_1', { price: 50 })

    expect(result.error).toBe('Slot price must be at least 100 pesewas')
  })
})

describe('cancelBookingSlot', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('cancels slot successfully', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ status: 'AVAILABLE', bookedCount: 0 }))
    mocks.bookingSlotUpdate.mockResolvedValue(mockSlot({ status: 'CANCELLED' }))

    const result = await cancelBookingSlot('slot_1', 'vendor_1')

    expect(result.success).toBe(true)
    expect(mocks.bookingSlotUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'slot_1' },
        data: { status: 'CANCELLED' },
      })
    )
  })

  it('rejects when slot not found', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(null)

    const result = await cancelBookingSlot('nonexistent', 'vendor_1')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Slot not found')
  })

  it('rejects when vendor does not own slot', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ vendorId: 'other_vendor' }))

    const result = await cancelBookingSlot('slot_1', 'vendor_1')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Forbidden')
  })

  it('rejects when slot is already PAST or CANCELLED', async () => {
    for (const status of ['PAST', 'CANCELLED']) {
      resetMocks()
      mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ status: status as any }))

      const result = await cancelBookingSlot('slot_1', 'vendor_1')
      expect(result.success).toBe(false)
      expect(result.error).toBe('Slot is already past or cancelled')
    }
  })

  it('rejects when slot has bookings', async () => {
    mocks.bookingSlotFindUnique.mockResolvedValue(mockSlot({ status: 'AVAILABLE', bookedCount: 2 }))

    const result = await cancelBookingSlot('slot_1', 'vendor_1')

    expect(result.success).toBe(false)
    expect(result.error).toBe('Cannot cancel slot with existing bookings. Cancel bookings first.')
  })
})

describe('getAvailableSlots', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('returns available slots with computed availability', async () => {
    const slots = [
      mockSlot({ id: 'slot_1', capacity: 3, bookedCount: 1 }),
      mockSlot({ id: 'slot_2', capacity: 2, bookedCount: 0 }),
      mockSlot({ id: 'slot_3', capacity: 1, bookedCount: 1 }),
    ]
    mocks.bookingSlotFindMany.mockResolvedValue(slots)

    const result = await getAvailableSlots(
      'service_1',
      new Date(Date.now() + 24 * 60 * 60 * 1000), // tomorrow
      new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days from now
    )

    expect(result).toHaveLength(3)
    expect(result[0]).toMatchObject({
      slotId: 'slot_1',
      capacity: 3,
      bookedCount: 1,
      availableCount: 2,
      isAvailable: true,
    })
    expect(result[1]).toMatchObject({
      slotId: 'slot_2',
      availableCount: 2,
      isAvailable: true,
    })
    expect(result[2]).toMatchObject({
      slotId: 'slot_3',
      availableCount: 0,
      isAvailable: false,
    })
  })

  it('filters by date range', async () => {
    const fromDate = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const toDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    mocks.bookingSlotFindMany.mockResolvedValue([])

    await getAvailableSlots('service_1', fromDate, toDate)

    expect(mocks.bookingSlotFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          serviceId: 'service_1',
          status: 'AVAILABLE',
          startAt: { gte: fromDate, lte: toDate },
        }),
      })
    )
  })
})

describe('markPastSlots', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('marks past slots as PAST', async () => {
    mocks.bookingSlotUpdateMany.mockResolvedValue({ count: 5 })

    const result = await markPastSlots()

    expect(result).toBe(5)
    expect(mocks.bookingSlotUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          endAt: expect.objectContaining({ lt: expect.any(Date) }),
          status: { in: ['AVAILABLE', 'FULLY_BOOKED'] },
        }),
        data: { status: 'PAST' },
      })
    )
  })
})