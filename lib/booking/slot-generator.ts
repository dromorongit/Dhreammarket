import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { PerformanceLogger } from '@/lib/performance'
import { logInfo, logError } from '@/lib/logger'
import { getVendorContext } from './vendor-context'
import {
  BOOKING_TIMEZONE,
  pesewasToGhs,
  type CreateSlotInputInternal,
} from './types'

export interface GenerateSlotsOptions {
  daysAhead?: number
  serviceId?: string
}

export interface GenerateSlotsResult {
  serviceId: string
  slotsCreated: number
  slotsSkipped: number
  errors: string[]
}

interface ServiceWithDetails {
  id: string
  vendorId: string
  store: { id: string; userId: string } | null
  durationMins: number
  bufferMins: number
  locationType: string
  travelFee: Prisma.Decimal
  startingPrice: Prisma.Decimal
  isActive: boolean
  status: string
  bookingEnabled: boolean
}

interface AvailabilityRule {
  id: string
  dayOfWeek: number
  startTime: string
  endTime: string
}

interface BlockedDate {
  date: Date
}

interface ExistingSlot {
  id: string
  startAt: Date
  endAt: Date
  status: string
}

interface ExistingBooking {
  slotId: string
  startAt: Date
  endAt: Date
  status: string
}

function parseTimeToMinutes(timeStr: string): number {
  const [hours, minutes] = timeStr.split(':').map(Number)
  return hours * 60 + minutes
}

function minutesToTime(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}`
}

function addMinutesToDate(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60 * 1000)
}

function isSameDay(date1: Date, date2: Date): boolean {
  return date1.getFullYear() === date2.getFullYear() &&
         date1.getMonth() === date2.getMonth() &&
         date1.getDate() === date2.getDate()
}

function getDayOfWeek(date: Date): number {
  return date.getUTCDay()
}

async function getServiceWithDetails(serviceId: string): Promise<ServiceWithDetails | null> {
  const service = await getPrisma().service.findUnique({
    where: { id: serviceId },
      select: {
        id: true,
        vendorId: true,
        durationMins: true,
        bufferMins: true,
        locationType: true,
        travelFee: true,
        startingPrice: true,
        isActive: true,
        status: true,
        bookingEnabled: true,
        store: { select: { id: true, userId: true } },
      },
  })

  if (!service) return null

  return {
    ...service,
    store: service.store,
  }
}

async function getAvailabilityRules(serviceId: string): Promise<AvailabilityRule[]> {
  const rules = await getPrisma().availabilityRule.findMany({
    where: { serviceId, isActive: true },
    select: { id: true, dayOfWeek: true, startTime: true, endTime: true },
    orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
  })

  return rules
}

async function getBlockedDates(serviceId: string, fromDate: Date, toDate: Date): Promise<Set<string>> {
  const blocked = await getPrisma().blockedDate.findMany({
    where: {
      serviceId,
      date: { gte: fromDate, lte: toDate },
    },
    select: { date: true },
  })

  const blockedSet = new Set<string>()
  for (const b of blocked) {
    const dateStr = b.date.toISOString().split('T')[0]
    blockedSet.add(dateStr)
  }
  return blockedSet
}

async function getExistingSlots(serviceId: string, fromDate: Date, toDate: Date): Promise<ExistingSlot[]> {
  const slots = await getPrisma().bookingSlot.findMany({
    where: {
      serviceId,
      startAt: { gte: fromDate, lte: toDate },
      status: { in: ['AVAILABLE', 'FULLY_BOOKED'] },
    },
    select: { id: true, startAt: true, endAt: true, status: true },
    orderBy: { startAt: 'asc' },
  })

  return slots
}

async function getExistingBookings(serviceId: string, fromDate: Date, toDate: Date): Promise<ExistingBooking[]> {
  const bookings = await getPrisma().booking.findMany({
    where: {
      serviceId,
      startAt: { gte: fromDate, lte: toDate },
      status: { in: ['PENDING', 'CONFIRMED', 'RESCHEDULED'] },
    },
    select: { slotId: true, startAt: true, endAt: true, status: true },
    orderBy: { startAt: 'asc' },
  })

  return bookings
}

function timeOverlaps(start1: Date, end1: Date, start2: Date, end2: Date): boolean {
  return start1 < end2 && end1 > start2
}

function generateSlotsForDay(
  service: ServiceWithDetails,
  rule: AvailabilityRule,
  date: Date,
  blockedDates: Set<string>,
  existingSlots: ExistingSlot[],
  existingBookings: ExistingBooking[],
  allDaySlots: { startAt: Date; endAt: Date }[]
): { startAt: Date; endAt: Date }[] {
  const dateStr = date.toISOString().split('T')[0]
  if (blockedDates.has(dateStr)) {
    return []
  }

  const ruleStartMinutes = parseTimeToMinutes(rule.startTime)
  const ruleEndMinutes = parseTimeToMinutes(rule.endTime)

  if (ruleStartMinutes >= ruleEndMinutes) {
    return []
  }

  const slotDuration = service.durationMins
  const bufferDuration = service.bufferMins + (service.locationType === 'AT_CUSTOMER' ? service.travelFee.toNumber() > 0 ? 30 : 0 : 0)
  const stepMinutes = slotDuration + bufferDuration

  const dayStart = new Date(date)
  dayStart.setUTCHours(Math.floor(ruleStartMinutes / 60), ruleStartMinutes % 60, 0, 0)

  const dayEnd = new Date(date)
  dayEnd.setUTCHours(Math.floor(ruleEndMinutes / 60), ruleEndMinutes % 60, 0, 0)

  const newSlots: { startAt: Date; endAt: Date }[] = []
  let currentStart = dayStart

  while (true) {
    const currentEnd = addMinutesToDate(currentStart, slotDuration)

    if (currentEnd > dayEnd) {
      break
    }

    let hasOverlap = false

    for (const existing of existingSlots) {
      if (timeOverlaps(currentStart, currentEnd, existing.startAt, existing.endAt)) {
        hasOverlap = true
        break
      }
    }

    if (!hasOverlap) {
      for (const booking of existingBookings) {
        if (timeOverlaps(currentStart, currentEnd, booking.startAt, booking.endAt)) {
          hasOverlap = true
          break
        }
      }
    }

    if (!hasOverlap) {
      for (const existing of allDaySlots) {
        if (timeOverlaps(currentStart, currentEnd, existing.startAt, existing.endAt)) {
          hasOverlap = true
          break
        }
      }
    }

    if (!hasOverlap) {
      newSlots.push({ startAt: new Date(currentStart), endAt: new Date(currentEnd) })
      allDaySlots.push({ startAt: new Date(currentStart), endAt: new Date(currentEnd) })
    }

    currentStart = addMinutesToDate(currentStart, stepMinutes)
  }

  return newSlots
}

export async function generateSlotsForService(
  serviceId: string,
  options: GenerateSlotsOptions = {},
  perf?: PerformanceLogger
): Promise<GenerateSlotsResult> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  const daysAhead = options.daysAhead ?? 30
  const now = new Date()
  const fromDate = new Date(now)
  fromDate.setUTCHours(0, 0, 0, 0)
  const toDate = new Date(now)
  toDate.setUTCDate(toDate.getUTCDate() + daysAhead)
  toDate.setUTCHours(23, 59, 59, 999)

  const result: GenerateSlotsResult = {
    serviceId,
    slotsCreated: 0,
    slotsSkipped: 0,
    errors: [],
  }

  try {
    const service = await getServiceWithDetails(serviceId)
    if (!service) {
      result.errors.push(`Service ${serviceId} not found`)
      perf?.markPrismaEnd(prismaPerfStart)
      return result
    }

    if (!service.isActive || service.status !== 'PUBLISHED') {
      result.errors.push(`Service ${serviceId} is not active or published`)
      perf?.markPrismaEnd(prismaPerfStart)
      return result
    }

    if (!service.bookingEnabled) {
      result.errors.push(`Service ${serviceId} is not booking-enabled`)
      perf?.markPrismaEnd(prismaPerfStart)
      return result
    }

    if (!service.store) {
      result.errors.push(`Service ${serviceId} has no associated store`)
      perf?.markPrismaEnd(prismaPerfStart)
      return result
    }

    const rules = await getAvailabilityRules(serviceId)
    if (rules.length === 0) {
      result.errors.push(`No active availability rules for service ${serviceId}`)
      perf?.markPrismaEnd(prismaPerfStart)
      return result
    }

    const blockedDates = await getBlockedDates(serviceId, fromDate, toDate)
    const existingSlots = await getExistingSlots(serviceId, fromDate, toDate)
    const existingBookings = await getExistingBookings(serviceId, fromDate, toDate)

    const allDaySlots: { startAt: Date; endAt: Date }[] = [...existingSlots.map(s => ({ startAt: s.startAt, endAt: s.endAt }))]

    for (let dayOffset = 0; dayOffset < daysAhead; dayOffset++) {
      const currentDate = new Date(fromDate)
      currentDate.setUTCDate(currentDate.getUTCDate() + dayOffset)

      const dayOfWeek = getDayOfWeek(currentDate)
      const dayRules = rules.filter(r => r.dayOfWeek === dayOfWeek)

      for (const rule of dayRules) {
        const newSlots = generateSlotsForDay(
          service,
          rule,
          currentDate,
          blockedDates,
          existingSlots,
          existingBookings,
          allDaySlots
        )

        for (const slot of newSlots) {
          try {
            const slotInput: CreateSlotInputInternal = {
              serviceId: service.id,
              vendorId: service.store!.userId,
              storeId: service.store.id,
              startAt: slot.startAt,
              endAt: slot.endAt,
              capacity: 1,
              price: service.startingPrice,
              currency: 'GHS',
            }

            await getPrisma().bookingSlot.create({
              data: {
                ...slotInput,
                price: pesewasToGhs(service.startingPrice.toNumber()),
                status: 'AVAILABLE',
              },
            })

            result.slotsCreated++
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
              result.slotsSkipped++
            } else {
              result.errors.push(`Failed to create slot for ${serviceId} at ${slot.startAt.toISOString()}: ${error instanceof Error ? error.message : 'Unknown error'}`)
            }
          }
        }
      }
    }

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Slots generated for service', { ...result })
    return result
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error generating slots for service', error)
    result.errors.push(`Failed to generate slots: ${error instanceof Error ? error.message : 'Unknown error'}`)
    return result
  }
}

export async function generateAllSlots(
  options: GenerateSlotsOptions = {},
  perf?: PerformanceLogger
): Promise<{ totalCreated: number; totalSkipped: number; results: GenerateSlotsResult[] }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const services = await getPrisma().service.findMany({
      where: {
        isActive: true,
        status: 'PUBLISHED',
        bookingEnabled: true,
      },
      select: { id: true },
    })

    const results: GenerateSlotsResult[] = []
    let totalCreated = 0
    let totalSkipped = 0

    for (const service of services) {
      if (options.serviceId && service.id !== options.serviceId) continue

      const result = await generateSlotsForService(service.id, { daysAhead: options.daysAhead }, perf)
      results.push(result)
      totalCreated += result.slotsCreated
      totalSkipped += result.slotsSkipped
    }

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('All slots generation completed', { totalCreated, totalSkipped, servicesCount: services.length })
    return { totalCreated, totalSkipped, results }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error generating all slots', error)
    throw error
  }
}

export interface CancelUncoveredSlotsResult {
  cancelledSlots: string[]
  conflictSlots: string[]
}

function isSlotCoveredByRules(
  slotStartAt: Date,
  slotEndAt: Date,
  rules: { dayOfWeek: number; startTime: string; endTime: string }[],
  blockedDates: Set<string>
): boolean {
  const dateStr = slotStartAt.toISOString().split('T')[0]
  if (blockedDates.has(dateStr)) return false

  const dayOfWeek = slotStartAt.getUTCDay()
  const slotStartMinutes = slotStartAt.getHours() * 60 + slotStartAt.getMinutes()
  const slotEndMinutes = slotEndAt.getHours() * 60 + slotEndAt.getMinutes()

  for (const rule of rules) {
    if (rule.dayOfWeek !== dayOfWeek) continue
    const [rh, rm] = rule.startTime.split(':').map(Number)
    const [eh, em] = rule.endTime.split(':').map(Number)
    const ruleStart = rh * 60 + rm
    const ruleEnd = eh * 60 + em
    if (slotStartMinutes >= ruleStart && slotEndMinutes <= ruleEnd) {
      return true
    }
  }
  return false
}

export async function cancelUncoveredSlots(
  serviceId: string,
  perf?: PerformanceLogger
): Promise<CancelUncoveredSlotsResult> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0
  const result: CancelUncoveredSlotsResult = { cancelledSlots: [], conflictSlots: [] }

  try {
    const now = new Date()

    const rules = await getPrisma().availabilityRule.findMany({
      where: { serviceId, isActive: true },
      select: { dayOfWeek: true, startTime: true, endTime: true },
    })

    const blocked = await getPrisma().blockedDate.findMany({
      where: { serviceId },
      select: { date: true },
    })
    const blockedDates = new Set<string>()
    for (const b of blocked) {
      blockedDates.add(b.date.toISOString().split('T')[0])
    }

    const slots = await getPrisma().bookingSlot.findMany({
      where: {
        serviceId,
        startAt: { gte: now },
        status: { in: ['AVAILABLE', 'FULLY_BOOKED'] },
      },
      select: { id: true, startAt: true, endAt: true, bookedCount: true },
    })

    for (const slot of slots) {
      const covered = isSlotCoveredByRules(slot.startAt, slot.endAt, rules, blockedDates)
      if (!covered) {
        if (slot.bookedCount > 0) {
          result.conflictSlots.push(slot.id)
        } else {
          await getPrisma().bookingSlot.update({
            where: { id: slot.id },
            data: { status: 'CANCELLED' },
          })
          result.cancelledSlots.push(slot.id)
        }
      }
    }

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Uncovered slots cancelled', { ...result, serviceId })
    return result
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error cancelling uncovered slots', error)
    result.conflictSlots = []
    result.cancelledSlots = []
    return result
  }
}
