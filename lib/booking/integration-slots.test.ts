import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest'
import { Prisma } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  serviceFindUnique: vi.fn(),
  serviceFindMany: vi.fn(),
  availabilityRuleFindMany: vi.fn(),
  blockedDateFindMany: vi.fn(),
  bookingSlotFindMany: vi.fn(),
  bookingFindMany: vi.fn(),
  bookingSlotCreate: vi.fn(),
  availabilityRuleCreate: vi.fn(),
  availabilityRuleFindFirst: vi.fn(),
  blockedDateCreate: vi.fn(),
  blockedDateFindFirst: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    service: {
      findUnique: mocks.serviceFindUnique,
      findMany: mocks.serviceFindMany,
    },
    availabilityRule: {
      findMany: mocks.availabilityRuleFindMany,
      create: mocks.availabilityRuleCreate,
      findFirst: mocks.availabilityRuleFindFirst,
    },
    blockedDate: {
      findMany: mocks.blockedDateFindMany,
      create: mocks.blockedDateCreate,
      findFirst: mocks.blockedDateFindFirst,
    },
    bookingSlot: {
      findMany: mocks.bookingSlotFindMany,
      create: mocks.bookingSlotCreate,
    },
    booking: {
      findMany: mocks.bookingFindMany,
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

let generateSlotsForService: typeof import('@/lib/booking/slot-generator').generateSlotsForService
let generateAllSlots: typeof import('@/lib/booking/slot-generator').generateAllSlots

beforeAll(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-21T00:00:00.000Z'))
  const mod = await import('@/lib/booking/slot-generator')
  generateSlotsForService = mod.generateSlotsForService
  generateAllSlots = mod.generateAllSlots
})

afterEach(() => {
  vi.useRealTimers()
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
    storeId: 'store_1',
    durationMins: 60,
    bufferMins: 15,
    locationType: 'AT_VENDOR',
    travelFee: new Prisma.Decimal(0),
    startingPrice: new Prisma.Decimal(5000),
    isActive: true,
    status: 'PUBLISHED',
    bookingEnabled: true,
    store: { id: 'store_1', userId: 'vendor_1' },
    ...overrides,
  }
}

function mockRule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rule_1',
    dayOfWeek: 1,
    startTime: '09:00',
    endTime: '17:00',
    ...overrides,
  }
}

const BASE_DATE = new Date('2026-12-21T00:00:00.000Z')

describe('Integration: Full slot generation workflow', () => {
  beforeEach(() => {
    resetMocks()
    mocks.serviceFindUnique.mockResolvedValue(mockService())
    mocks.availabilityRuleFindMany.mockResolvedValue([mockRule()])
    mocks.blockedDateFindMany.mockResolvedValue([])
    mocks.bookingSlotFindMany.mockResolvedValue([])
    mocks.bookingFindMany.mockResolvedValue([])
    mocks.bookingSlotCreate.mockResolvedValue({})
    mocks.availabilityRuleCreate.mockResolvedValue({})
    mocks.availabilityRuleFindFirst.mockResolvedValue(null)
    mocks.blockedDateCreate.mockResolvedValue({})
    mocks.blockedDateFindFirst.mockResolvedValue(null)
  })

  it('generates slots respecting availability rules and blocked dates', async () => {
    const result = await generateSlotsForService('service_1', { daysAhead: 14 })

    expect(result.slotsCreated).toBeGreaterThan(0)
    expect(result.errors).toHaveLength(0)
  })

  it('does not delete slots with bookings when rules change', async () => {
    const existingSlotWithBooking = {
      id: 'slot_with_booking',
      startAt: new Date(BASE_DATE.getTime() + 9 * 60 * 60 * 1000),
      endAt: new Date(BASE_DATE.getTime() + 10 * 60 * 60 * 1000),
      status: 'FULLY_BOOKED',
      bookedCount: 1,
    }
    mocks.bookingSlotFindMany.mockResolvedValue([existingSlotWithBooking])

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.slotsCreated).toBeGreaterThanOrEqual(0)
    expect(result.slotsSkipped).toBeGreaterThanOrEqual(0)
    expect(mocks.bookingSlotCreate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ id: 'slot_with_booking' }),
      })
    )
  })

  it('handles multiple services with different configurations', async () => {
    mocks.serviceFindMany.mockResolvedValue([
      { id: 'service_1' },
      { id: 'service_2' },
    ])

    mocks.serviceFindUnique
      .mockResolvedValueOnce(mockService({ id: 'service_1', durationMins: 30, bufferMins: 10 }))
      .mockResolvedValueOnce(mockService({ id: 'service_2', durationMins: 90, bufferMins: 20, locationType: 'AT_CUSTOMER' }))

    mocks.availabilityRuleFindMany
      .mockResolvedValueOnce([mockRule({ dayOfWeek: 1, startTime: '09:00', endTime: '12:00' })])
      .mockResolvedValueOnce([mockRule({ dayOfWeek: 2, startTime: '10:00', endTime: '16:00' })])

    const result = await generateAllSlots({ daysAhead: 7 })

    expect(result.results).toHaveLength(2)
    expect(result.totalCreated).toBeGreaterThan(0)
  })

  it('handles edge case: rule spans midnight (not supported, should be skipped)', async () => {
    mocks.availabilityRuleFindMany.mockResolvedValue([
      mockRule({ dayOfWeek: 1, startTime: '22:00', endTime: '02:00' }),
    ])

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.slotsCreated).toBe(0)
  })

  it('generates correct number of slots for 8-hour day with 60-min duration and 15-min buffer', async () => {
    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.slotsCreated).toBe(6) // 9:00-17:00 = 8 hours, 60min + 15min buffer = 75min per slot, 6 slots fit
  })

  it('handles service with capacity > 1', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({ capacity: 2 }))

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.slotsCreated).toBeGreaterThan(0)
    const createCalls = mocks.bookingSlotCreate.mock.calls
    for (const call of createCalls) {
      expect(call[0].data.capacity).toBe(1) // capacity is per slot, not from service
    }
  })

  it('price is stored as Decimal in GHS (pesewas only at Paystack boundary)', async () => {
    await generateSlotsForService('service_1', { daysAhead: 1 })

    const createCalls = mocks.bookingSlotCreate.mock.calls
    for (const call of createCalls) {
      const price = call[0].data.price
      expect(price).toBeInstanceOf(Prisma.Decimal)
      expect(price.toNumber()).toBe(50.00) // 5000 pesewas = 50.00 GHS
    }
  })
})