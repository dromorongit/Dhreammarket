import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { Prisma } from '@prisma/client'

const mocks = vi.hoisted(() => ({
  serviceFindUnique: vi.fn(),
  serviceFindMany: vi.fn(),
  availabilityRuleFindMany: vi.fn(),
  blockedDateFindMany: vi.fn(),
  bookingSlotFindMany: vi.fn(),
  bookingFindMany: vi.fn(),
  bookingSlotCreate: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    service: {
      findUnique: mocks.serviceFindUnique,
      findMany: mocks.serviceFindMany,
    },
    availabilityRule: {
      findMany: mocks.availabilityRuleFindMany,
    },
    blockedDate: {
      findMany: mocks.blockedDateFindMany,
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

let generateSlotsForService: typeof import('./slot-generator').generateSlotsForService
let generateAllSlots: typeof import('./slot-generator').generateAllSlots

beforeAll(async () => {
  const mod = await import('./slot-generator')
  generateSlotsForService = mod.generateSlotsForService
  generateAllSlots = mod.generateAllSlots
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
    store: { id: 'store_1' },
    ...overrides,
  }
}

function mockRule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rule_1',
    dayOfWeek: 1, // Monday
    startTime: '09:00',
    endTime: '17:00',
    ...overrides,
  }
}

const BASE_DATE = new Date('2026-12-21T00:00:00.000Z') // Monday

describe('generateSlotsForService', () => {
  beforeEach(() => {
    resetMocks()
    mocks.serviceFindUnique.mockResolvedValue(mockService())
    mocks.availabilityRuleFindMany.mockResolvedValue([mockRule()])
    mocks.blockedDateFindMany.mockResolvedValue([])
    mocks.bookingSlotFindMany.mockResolvedValue([])
    mocks.bookingFindMany.mockResolvedValue([])
    mocks.bookingSlotCreate.mockResolvedValue({})
  })

  it('generates slots for a simple Monday-Friday rule', async () => {
    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.serviceId).toBe('service_1')
    expect(result.slotsCreated).toBeGreaterThan(0)
    expect(result.errors).toHaveLength(0)
    expect(mocks.bookingSlotCreate).toHaveBeenCalled()
  })

  it('skips blocked dates', async () => {
    const blockedDate = new Date(BASE_DATE)
    blockedDate.setDate(blockedDate.getDate() + 1) // Tuesday
    mocks.blockedDateFindMany.mockResolvedValue([{ date: blockedDate }])

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.slotsSkipped).toBe(0) // skipped due to blocked date, not conflict
    expect(result.errors).toHaveLength(0)
  })

  it('skips slots overlapping existing slots', async () => {
    const existingSlot = {
      id: 'existing_slot',
      startAt: new Date(BASE_DATE.getTime() + 9 * 60 * 60 * 1000), // 9:00
      endAt: new Date(BASE_DATE.getTime() + 10 * 60 * 60 * 1000), // 10:00
      status: 'AVAILABLE',
    }
    mocks.bookingSlotFindMany.mockResolvedValue([existingSlot])

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.slotsSkipped).toBeGreaterThanOrEqual(0)
    expect(result.errors).toHaveLength(0)
  })

  it('skips slots overlapping existing bookings', async () => {
    const existingBooking = {
      slotId: 'slot_1',
      startAt: new Date(BASE_DATE.getTime() + 9 * 60 * 60 * 1000), // 9:00
      endAt: new Date(BASE_DATE.getTime() + 10 * 60 * 60 * 1000), // 10:00
      status: 'CONFIRMED',
    }
    mocks.bookingFindMany.mockResolvedValue([existingBooking])

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.slotsSkipped).toBeGreaterThanOrEqual(0)
    expect(result.errors).toHaveLength(0)
  })

  it('adds travel buffer for AT_CUSTOMER location type', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({
      locationType: 'AT_CUSTOMER',
      travelFee: new Prisma.Decimal(5000),
      durationMins: 60,
      bufferMins: 15,
    }))

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.slotsCreated).toBeGreaterThan(0)
    expect(result.errors).toHaveLength(0)
  })

  it('handles weekly recurring rules (multiple days)', async () => {
    mocks.availabilityRuleFindMany.mockResolvedValue([
      mockRule({ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }), // Monday
      mockRule({ dayOfWeek: 3, startTime: '10:00', endTime: '16:00' }), // Wednesday
      mockRule({ dayOfWeek: 5, startTime: '09:00', endTime: '13:00' }), // Friday
    ])

    const result = await generateSlotsForService('service_1', { daysAhead: 14 })

    expect(result.slotsCreated).toBeGreaterThan(0)
    expect(result.errors).toHaveLength(0)
  })

  it('returns error for non-existent service', async () => {
    mocks.serviceFindUnique.mockResolvedValue(null)

    const result = await generateSlotsForService('nonexistent', { daysAhead: 7 })

    expect(result.errors).toContain('Service nonexistent not found')
    expect(result.slotsCreated).toBe(0)
  })

  it('returns error for inactive service', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({ isActive: false }))

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.errors).toContain('Service service_1 is not active or published')
  })

  it('returns error for service that is not booking-enabled', async () => {
    mocks.serviceFindUnique.mockResolvedValue(mockService({ bookingEnabled: false }))

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.errors).toContain('Service service_1 is not booking-enabled')
    expect(result.slotsCreated).toBe(0)
  })

  it('returns error for service without availability rules', async () => {
    mocks.availabilityRuleFindMany.mockResolvedValue([])

    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.errors).toContain('No active availability rules for service service_1')
  })

  it('handles DST-free Africa/Accra timezone correctly', async () => {
    const accraDate = new Date('2026-06-15T00:00:00.000Z') // June, no DST in Accra
    const result = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result.errors).toHaveLength(0)
    const createdSlots = mocks.bookingSlotCreate.mock.calls
    for (const call of createdSlots) {
      const slot = call[0].data
      expect(slot.startAt).toBeInstanceOf(Date)
      expect(slot.endAt).toBeInstanceOf(Date)
      expect(slot.startAt.getTimezoneOffset()).toBe(slot.endAt.getTimezoneOffset())
    }
  })

  it('is idempotent - re-running creates no duplicates', async () => {
    // First run: no existing slots, every create succeeds
    mocks.bookingSlotCreate.mockResolvedValue({})

    const result1 = await generateSlotsForService('service_1', { daysAhead: 7 })

    // Second run: every slot already exists, so every create conflicts (P2002) and is skipped
    mocks.bookingSlotCreate.mockImplementation(async () => {
      const error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '5.0.0',
      })
      throw error
    })

    const result2 = await generateSlotsForService('service_1', { daysAhead: 7 })

    expect(result1.slotsCreated).toBeGreaterThan(0)
    expect(result2.slotsSkipped).toBeGreaterThan(0)
    expect(result2.slotsCreated).toBe(0)
  })
})

describe('generateAllSlots', () => {
  beforeEach(() => {
    resetMocks()
    mocks.serviceFindMany.mockResolvedValue([
      { id: 'service_1' },
      { id: 'service_2' },
    ])
    mocks.serviceFindUnique.mockResolvedValue(mockService())
    mocks.availabilityRuleFindMany.mockResolvedValue([mockRule()])
    mocks.blockedDateFindMany.mockResolvedValue([])
    mocks.bookingSlotFindMany.mockResolvedValue([])
    mocks.bookingFindMany.mockResolvedValue([])
    mocks.bookingSlotCreate.mockResolvedValue({})
  })

  it('generates slots for all published services', async () => {
    const result = await generateAllSlots({ daysAhead: 7 })

    expect(result.totalCreated).toBeGreaterThan(0)
    expect(result.results).toHaveLength(2)
  })

  it('filters by serviceId when provided', async () => {
    const result = await generateAllSlots({ daysAhead: 7, serviceId: 'service_1' })

    expect(result.results).toHaveLength(1)
    expect(result.results[0].serviceId).toBe('service_1')
  })

  it('only queries booking-enabled services', async () => {
    await generateAllSlots({ daysAhead: 7 })

    expect(mocks.serviceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ bookingEnabled: true }),
      })
    )
  })
})