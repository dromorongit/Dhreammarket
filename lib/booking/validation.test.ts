import { describe, it, expect } from 'vitest'
import {
  createSlotSchema,
  updateSlotSchema,
  getSlotsQuerySchema,
  createBookingSchema,
  getBookingsQuerySchema,
  cancelBookingSchema,
  verifyPaymentSchema,
  webhookEventSchema,
} from './validation'

describe('createSlotSchema', () => {
  const validInput = {
    serviceId: 'cuid1234567890123456789012',
    startAt: '2025-01-15T10:00:00.000Z',
    endAt: '2025-01-15T11:00:00.000Z',
    capacity: 2,
    price: 5000,
    currency: 'GHS',
  }

  it('accepts valid input', () => {
    const result = createSlotSchema.safeParse(validInput)
    expect(result.success).toBe(true)
  })

  it('rejects invalid serviceId', () => {
    const result = createSlotSchema.safeParse({ ...validInput, serviceId: 'invalid' })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.serviceId).toContain('Invalid service ID')
    }
  })

  it('rejects invalid startAt format', () => {
    const result = createSlotSchema.safeParse({ ...validInput, startAt: 'not-a-date' })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.startAt).toContain('Invalid start date/time')
    }
  })

  it('rejects invalid endAt format', () => {
    const result = createSlotSchema.safeParse({ ...validInput, endAt: 'not-a-date' })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.endAt).toContain('Invalid end date/time')
    }
  })

  it('rejects when startAt is after endAt', () => {
    const result = createSlotSchema.safeParse({
      ...validInput,
      startAt: '2025-01-15T11:00:00.000Z',
      endAt: '2025-01-15T10:00:00.000Z',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.startAt).toContain('Start time must be before end time')
    }
  })

  it('rejects when duration is less than 15 minutes', () => {
    const result = createSlotSchema.safeParse({
      ...validInput,
      startAt: '2025-01-15T10:00:00.000Z',
      endAt: '2025-01-15T10:10:00.000Z',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.endAt).toContain('Slot duration must be at least 15 minutes')
    }
  })

  it('rejects when duration exceeds 8 hours', () => {
    const result = createSlotSchema.safeParse({
      ...validInput,
      startAt: '2025-01-15T10:00:00.000Z',
      endAt: '2025-01-15T19:00:00.000Z',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.endAt).toContain('Slot duration cannot exceed 8 hours')
    }
  })

  it('rejects price below minimum', () => {
    const result = createSlotSchema.safeParse({ ...validInput, price: 50 })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.price).toContain('Slot price must be at least 100 pesewas')
    }
  })

  it('defaults capacity to 1', () => {
    const { capacity, ...input } = validInput
    const result = createSlotSchema.safeParse(input)
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.capacity).toBe(1)
    }
  })

  it('defaults currency to GHS', () => {
    const { currency, ...input } = validInput
    const result = createSlotSchema.safeParse(input)
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.currency).toBe('GHS')
    }
  })

  it('accepts optional recurrenceRule', () => {
    const result = createSlotSchema.safeParse({ ...validInput, recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO' })
    expect(result.success).toBe(true)
  })

  it('accepts optional recurrenceEndAt', () => {
    const result = createSlotSchema.safeParse({ ...validInput, recurrenceEndAt: '2025-12-31T23:59:59.000Z' })
    expect(result.success).toBe(true)
  })
})

describe('updateSlotSchema', () => {
  it('accepts valid partial updates', () => {
    const result = updateSlotSchema.safeParse({
      capacity: 3,
      price: 6000,
    })
    expect(result.success).toBe(true)
  })

  it('rejects invalid startAt format', () => {
    const result = updateSlotSchema.safeParse({ startAt: 'not-a-date' })
    expect(result.success).toBe(false)
  })

  it('rejects invalid endAt format', () => {
    const result = updateSlotSchema.safeParse({ endAt: 'not-a-date' })
    expect(result.success).toBe(false)
  })

  it('rejects when startAt >= endAt', () => {
    const result = updateSlotSchema.safeParse({
      startAt: '2025-01-15T11:00:00.000Z',
      endAt: '2025-01-15T10:00:00.000Z',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.startAt).toContain('Start time must be before end time')
    }
  })

  it('rejects duration less than 15 minutes', () => {
    const result = updateSlotSchema.safeParse({
      startAt: '2025-01-15T10:00:00.000Z',
      endAt: '2025-01-15T10:10:00.000Z',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.endAt).toContain('Slot duration must be at least 15 minutes')
    }
  })

  it('rejects price below minimum', () => {
    const result = updateSlotSchema.safeParse({ price: 50 })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.price).toContain('Slot price must be at least 100 pesewas')
    }
  })

  it('accepts nullable recurrenceRule', () => {
    const result = updateSlotSchema.safeParse({ recurrenceRule: null })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.recurrenceRule).toBeNull()
    }
  })

  it('accepts nullable recurrenceEndAt', () => {
    const result = updateSlotSchema.safeParse({ recurrenceEndAt: null })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.recurrenceEndAt).toBeNull()
    }
  })

  it('accepts valid status values', () => {
    for (const status of ['AVAILABLE', 'FULLY_BOOKED', 'CANCELLED', 'PAST']) {
      const result = updateSlotSchema.safeParse({ status })
      expect(result.success).toBe(true)
    }
  })

  it('rejects invalid status', () => {
    const result = updateSlotSchema.safeParse({ status: 'INVALID' })
    expect(result.success).toBe(false)
  })
})

describe('getSlotsQuerySchema', () => {
  it('accepts valid query params', () => {
    const result = getSlotsQuerySchema.safeParse({
      serviceId: 'cuid1234567890123456789012',
      vendorId: 'cuid1234567890123456789012',
      storeId: 'cuid1234567890123456789012',
      status: 'AVAILABLE,FULLY_BOOKED',
      startAtFrom: '2025-01-01T00:00:00.000Z',
      startAtTo: '2025-12-31T23:59:59.000Z',
      page: '2',
      limit: '50',
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.page).toBe(2)
      expect(result.data.limit).toBe(50)
    }
  })

  it('defaults page to 1', () => {
    const result = getSlotsQuerySchema.safeParse({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.page).toBe(1)
    }
  })

  it('defaults limit to 20', () => {
    const result = getSlotsQuerySchema.safeParse({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.limit).toBe(20)
    }
  })

  it('rejects limit > 100', () => {
    const result = getSlotsQuerySchema.safeParse({ limit: '150' })
    expect(result.success).toBe(false)
  })

  it('rejects invalid serviceId', () => {
    const result = getSlotsQuerySchema.safeParse({ serviceId: 'invalid' })
    expect(result.success).toBe(false)
  })
})

describe('createBookingSchema', () => {
  it('accepts valid input', () => {
    const result = createBookingSchema.safeParse({
      slotId: 'cuid1234567890123456789012',
      quantity: 2,
    })
    expect(result.success).toBe(true)
  })

  it('defaults quantity to 1', () => {
    const result = createBookingSchema.safeParse({ slotId: 'cuid1234567890123456789012' })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.quantity).toBe(1)
    }
  })

  it('rejects invalid slotId', () => {
    const result = createBookingSchema.safeParse({ slotId: 'invalid' })
    expect(result.success).toBe(false)
  })

  it('rejects quantity < 1', () => {
    const result = createBookingSchema.safeParse({
      slotId: 'cuid1234567890123456789012',
      quantity: 0,
    })
    expect(result.success).toBe(false)
  })
})

describe('getBookingsQuerySchema', () => {
  it('accepts valid query params', () => {
    const result = getBookingsQuerySchema.safeParse({
      customerId: 'cuid1234567890123456789012',
      vendorId: 'cuid1234567890123456789012',
      storeId: 'cuid1234567890123456789012',
      serviceId: 'cuid1234567890123456789012',
      status: 'PENDING,CONFIRMED',
      page: '2',
      limit: '50',
    })
    expect(result.success).toBe(true)
  })

  it('defaults page and limit', () => {
    const result = getBookingsQuerySchema.safeParse({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.page).toBe(1)
      expect(result.data.limit).toBe(20)
    }
  })
})

describe('cancelBookingSchema', () => {
  it('accepts valid reason', () => {
    const result = cancelBookingSchema.safeParse({ reason: 'Customer cancelled' })
    expect(result.success).toBe(true)
  })

  it('accepts missing reason', () => {
    const result = cancelBookingSchema.safeParse({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.reason).toBeUndefined()
    }
  })

  it('rejects reason > 500 chars', () => {
    const result = cancelBookingSchema.safeParse({ reason: 'a'.repeat(501) })
    expect(result.success).toBe(false)
  })
})

describe('verifyPaymentSchema', () => {
  it('accepts valid reference', () => {
    const result = verifyPaymentSchema.safeParse({ reference: 'PAY-abc123' })
    expect(result.success).toBe(true)
  })

  it('rejects empty reference', () => {
    const result = verifyPaymentSchema.safeParse({ reference: '' })
    expect(result.success).toBe(false)
  })

  it('rejects missing reference', () => {
    const result = verifyPaymentSchema.safeParse({})
    expect(result.success).toBe(false)
  })
})

describe('webhookEventSchema', () => {
  it('accepts charge.success', () => {
    const result = webhookEventSchema.safeParse({ reference: 'PAY-abc123', event: 'charge.success' })
    expect(result.success).toBe(true)
  })

  it('accepts charge.failed', () => {
    const result = webhookEventSchema.safeParse({ reference: 'PAY-abc123', event: 'charge.failed' })
    expect(result.success).toBe(true)
  })

  it('rejects invalid event', () => {
    const result = webhookEventSchema.safeParse({ reference: 'PAY-abc123', event: 'charge.refunded' })
    expect(result.success).toBe(false)
  })

  it('rejects missing reference', () => {
    const result = webhookEventSchema.safeParse({ event: 'charge.success' })
    expect(result.success).toBe(false)
  })
})