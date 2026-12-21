import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { PerformanceLogger } from '@/lib/performance'
import { logInfo, logError } from '@/lib/logger'
import {
  BOOKING_TIMEZONE,
  MIN_SLOT_DURATION_MINUTES,
  MAX_SLOT_DURATION_HOURS,
  SLOT_PRICE_MIN_PESEWAS,
  DEFAULT_SLOT_CAPACITY,
  type CreateSlotInputInternal,
  type SlotAvailability,
  ghsToPesewas,
  pesewasToGhs,
} from './types'

export async function createBookingSlot(
  input: CreateSlotInputInternal,
  perf?: PerformanceLogger
): Promise<{ slot: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const {
      serviceId,
      vendorId,
      storeId,
      startAt,
      endAt,
      capacity = DEFAULT_SLOT_CAPACITY,
      price,
      currency = 'GHS',
      recurrenceRule,
      recurrenceEndAt,
    } = input

    if (startAt >= endAt) {
      return { slot: null, error: 'Start time must be before end time' }
    }

    const durationMs = endAt.getTime() - startAt.getTime()
    const durationMinutes = durationMs / (1000 * 60)
    const durationHours = durationMinutes / 60

    if (durationMinutes < MIN_SLOT_DURATION_MINUTES) {
      return { slot: null, error: `Slot duration must be at least ${MIN_SLOT_DURATION_MINUTES} minutes` }
    }

    if (durationHours > MAX_SLOT_DURATION_HOURS) {
      return { slot: null, error: `Slot duration cannot exceed ${MAX_SLOT_DURATION_HOURS} hours` }
    }

    if (price.toNumber() < SLOT_PRICE_MIN_PESEWAS) {
      return { slot: null, error: `Slot price must be at least ${SLOT_PRICE_MIN_PESEWAS} pesewas` }
    }

    if (capacity < 1) {
      return { slot: null, error: 'Capacity must be at least 1' }
    }

    if (startAt < new Date()) {
      return { slot: null, error: 'Cannot create slots in the past' }
    }

    const service = await getPrisma().service.findUnique({
      where: { id: serviceId },
      select: { id: true, vendorId: true, store: { select: { id: true, userId: true } }, isActive: true, status: true },
    })

    if (!service) {
      return { slot: null, error: 'Service not found' }
    }

    if (!service.isActive || service.status !== 'PUBLISHED') {
      return { slot: null, error: 'Service is not available for booking' }
    }

    if (service.store.userId !== vendorId) {
      return { slot: null, error: 'Service does not belong to this vendor' }
    }

    if (service.store.id !== storeId) {
      return { slot: null, error: 'Service does not belong to this store' }
    }

    const existingOverlap = await getPrisma().bookingSlot.findFirst({
      where: {
        serviceId,
        startAt: { lt: endAt },
        endAt: { gt: startAt },
        status: { in: ['AVAILABLE', 'FULLY_BOOKED'] },
      },
    })

    if (existingOverlap) {
      return { slot: null, error: 'A slot already exists for this time range' }
    }

    const slot = await getPrisma().bookingSlot.create({
      data: {
        serviceId,
        vendorId,
        storeId,
        startAt,
        endAt,
        capacity,
        price: pesewasToGhs(price.toNumber()),
        currency,
        recurrenceRule: recurrenceRule || null,
        recurrenceEndAt: recurrenceEndAt || null,
        status: 'AVAILABLE',
      },
      include: {
        service: { select: { id: true, title: true, slug: true } },
        store: { select: { id: true, name: true, slug: true } },
      },
    })

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking slot created', { slotId: slot.id, serviceId, startAt: startAt.toISOString() })
    return { slot }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error creating booking slot', error)
    return { slot: null, error: 'Failed to create booking slot' }
  }
}

export async function getBookingSlots(
  filters: {
    serviceId?: string
    vendorId?: string
    storeId?: string
    status?: string[]
    startAtFrom?: Date
    startAtTo?: Date
    page?: number
    limit?: number
  },
  perf?: PerformanceLogger
): Promise<{ slots: any[]; total: number; totalPages: number }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const {
      serviceId,
      vendorId,
      storeId,
      status,
      startAtFrom,
      startAtTo,
      page = 1,
      limit = 20,
    } = filters

    const where: Prisma.BookingSlotWhereInput = {}

    if (serviceId) where.serviceId = serviceId
    if (vendorId) where.vendorId = vendorId
    if (storeId) where.storeId = storeId
    if (status && status.length > 0) where.status = { in: status as any }
    if (startAtFrom || startAtTo) {
      where.startAt = {}
      if (startAtFrom) where.startAt.gte = startAtFrom
      if (startAtTo) where.startAt.lte = startAtTo
    }

    const skip = (page - 1) * limit

    const [slots, total] = await Promise.all([
      getPrisma().bookingSlot.findMany({
        where,
        skip,
        take: limit,
        orderBy: { startAt: 'asc' },
        include: {
          service: { select: { id: true, title: true, slug: true, thumbnail: true } },
          store: { select: { id: true, name: true, slug: true } },
        },
      }),
      getPrisma().bookingSlot.count({ where }),
    ])

    perf?.markPrismaEnd(prismaPerfStart)

    const totalPages = Math.ceil(total / limit)

    return { slots, total, totalPages }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error fetching booking slots', error)
    throw error
  }
}

export async function getBookingSlotById(slotId: string, perf?: PerformanceLogger): Promise<any> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const slot = await getPrisma().bookingSlot.findUnique({
      where: { id: slotId },
      include: {
        service: {
          select: {
            id: true,
            title: true,
            slug: true,
            description: true,
            thumbnail: true,
            vendorId: true,
            categoryId: true,
          },
        },
        store: { select: { id: true, name: true, slug: true, isVerified: true } },
        vendor: {
          select: {
            id: true,
            email: true,
            profile: { select: { firstName: true, lastName: true, avatar: true } },
          },
        },
      },
    })

    perf?.markPrismaEnd(prismaPerfStart)
    return slot
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error fetching booking slot', error)
    throw error
  }
}

export async function updateBookingSlot(
  slotId: string,
  vendorId: string,
  updates: Partial<{
    startAt: Date
    endAt: Date
    capacity: number
    price: number // pesewas input
    currency: string
    status: string
    recurrenceRule: string | null
    recurrenceEndAt: Date | null
  }>,
  perf?: PerformanceLogger
): Promise<{ slot: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const existing = await getPrisma().bookingSlot.findUnique({
      where: { id: slotId },
      select: { vendorId: true, status: true, startAt: true, endAt: true, capacity: true, bookedCount: true, serviceId: true },
    })

    if (!existing) {
      return { slot: null, error: 'Slot not found' }
    }

    if (existing.vendorId !== vendorId) {
      return { slot: null, error: 'Forbidden' }
    }

    if (existing.status === 'PAST' || existing.status === 'CANCELLED') {
      return { slot: null, error: 'Cannot modify past or cancelled slots' }
    }

    if (updates.startAt || updates.endAt) {
      const newStart = updates.startAt ?? existing.startAt
      const newEnd = updates.endAt ?? existing.endAt

      if (newStart >= newEnd) {
        return { slot: null, error: 'Start time must be before end time' }
      }

      const durationMinutes = (newEnd.getTime() - newStart.getTime()) / (1000 * 60)
      if (durationMinutes < MIN_SLOT_DURATION_MINUTES) {
        return { slot: null, error: `Slot duration must be at least ${MIN_SLOT_DURATION_MINUTES} minutes` }
      }

      if (newStart < new Date() && !updates.startAt) {
        return { slot: null, error: 'Cannot move slot to the past' }
      }

      const overlap = await getPrisma().bookingSlot.findFirst({
        where: {
          id: { not: slotId },
          serviceId: existing.serviceId,
          startAt: { lt: newEnd },
          endAt: { gt: newStart },
          status: { in: ['AVAILABLE', 'FULLY_BOOKED'] },
        },
      })

      if (overlap) {
        return { slot: null, error: 'Another slot exists for this time range' }
      }
    }

    if (updates.capacity !== undefined && updates.capacity < existing.bookedCount) {
      return { slot: null, error: `Capacity cannot be less than booked count (${existing.bookedCount})` }
    }

    if (updates.price !== undefined && updates.price < SLOT_PRICE_MIN_PESEWAS) {
      return { slot: null, error: `Slot price must be at least ${SLOT_PRICE_MIN_PESEWAS} pesewas` }
    }

    const updateData: any = { ...updates }
    if (updates.price !== undefined) {
      updateData.price = pesewasToGhs(updates.price)
    }

    const slot = await getPrisma().bookingSlot.update({
      where: { id: slotId },
      data: {
        ...updateData,
        recurrenceRule: updates.recurrenceRule ?? undefined,
        recurrenceEndAt: updates.recurrenceEndAt ?? undefined,
      },
      include: {
        service: { select: { id: true, title: true, slug: true } },
        store: { select: { id: true, name: true, slug: true } },
      },
    })

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking slot updated', { slotId, updates: Object.keys(updates) })
    return { slot }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error updating booking slot', error)
    return { slot: null, error: 'Failed to update booking slot' }
  }
}

export async function cancelBookingSlot(slotId: string, vendorId: string, perf?: PerformanceLogger): Promise<{ success: boolean; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const slot = await getPrisma().bookingSlot.findUnique({
      where: { id: slotId },
      select: { vendorId: true, status: true, startAt: true, bookedCount: true },
    })

    if (!slot) {
      return { success: false, error: 'Slot not found' }
    }

    if (slot.vendorId !== vendorId) {
      return { success: false, error: 'Forbidden' }
    }

    if (slot.status === 'PAST' || slot.status === 'CANCELLED') {
      return { success: false, error: 'Slot is already past or cancelled' }
    }

    if (slot.bookedCount > 0) {
      return { success: false, error: 'Cannot cancel slot with existing bookings. Cancel bookings first.' }
    }

    await getPrisma().bookingSlot.update({
      where: { id: slotId },
      data: { status: 'CANCELLED' },
    })

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking slot cancelled', { slotId })
    return { success: true }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error cancelling booking slot', error)
    return { success: false, error: 'Failed to cancel booking slot' }
  }
}

export async function getAvailableSlots(
  serviceId: string,
  fromDate: Date,
  toDate: Date,
  perf?: PerformanceLogger
): Promise<SlotAvailability[]> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const slots = await getPrisma().bookingSlot.findMany({
      where: {
        serviceId,
        status: 'AVAILABLE',
        startAt: { gte: fromDate, lte: toDate },
      },
      orderBy: { startAt: 'asc' },
    })

    perf?.markPrismaEnd(prismaPerfStart)

    return slots.map((slot) => ({
      slotId: slot.id,
      serviceId: slot.serviceId,
      startAt: slot.startAt,
      endAt: slot.endAt,
      capacity: slot.capacity,
      bookedCount: slot.bookedCount,
      availableCount: slot.capacity - slot.bookedCount,
      price: slot.price,
      currency: slot.currency,
      isAvailable: slot.capacity > slot.bookedCount,
    }))
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error fetching available slots', error)
    throw error
  }
}

export async function markPastSlots(perf?: PerformanceLogger): Promise<number> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const now = new Date()
    const result = await getPrisma().bookingSlot.updateMany({
      where: {
        endAt: { lt: now },
        status: { in: ['AVAILABLE', 'FULLY_BOOKED'] },
      },
      data: { status: 'PAST' },
    })

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Marked past slots', { count: result.count })
    return result.count
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error marking past slots', error)
    throw error
  }
}