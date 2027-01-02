import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { PerformanceLogger } from '@/lib/performance'
import { logInfo, logError } from '@/lib/logger'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { normalizeGhanaPhoneNumber } from '@/lib/phone'
import { createAuditLog } from '@/lib/audit-log'
import { pesewasToGhs } from './types'
import { buildPolicySnapshot } from './deposit'
import { ActorTypeValue } from './state-machine'
import { getVendorContext } from './vendor-context'

export const MANUAL_BOOKING_SOURCES = ['WALK_IN', 'WHATSAPP'] as const
export type ManualBookingSource = (typeof MANUAL_BOOKING_SOURCES)[number]

export const OFFLINE_PAYMENT_METHOD = 'OFFLINE'

interface CreateManualBookingInput {
  serviceId: string
  startAt: string | Date
  guestName: string
  guestPhone: string
  guestEmail?: string | null
  source: ManualBookingSource
  notes?: string
  amountPaidOffline?: number // GHS
  override?: boolean
}

async function writeManualStatusHistory(
  tx: Prisma.TransactionClient,
  bookingId: string,
  toStatus: string,
  actorId: string,
  actorType: ActorTypeValue,
  notes?: string,
  metadata?: Record<string, unknown>
) {
  await tx.bookingStatusHistory.create({
    data: {
      bookingId,
      status: toStatus as any,
      changedBy: actorId,
      actorType,
      notes,
      metadata: metadata as Prisma.InputJsonValue | undefined,
    },
  })
}

export async function createManualBooking(
  input: CreateManualBookingInput,
  vendorUserId: string,
  perf?: PerformanceLogger
): Promise<{ booking: any; payment: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const {
      serviceId,
      startAt,
      guestName,
      guestPhone,
      guestEmail,
      source,
      notes,
      amountPaidOffline = 0,
      override = false,
    } = input

    if (!guestName || !guestName.trim()) {
      return { booking: null, payment: null, error: 'Guest name is required' }
    }
    if (!guestPhone || !guestPhone.trim()) {
      return { booking: null, payment: null, error: 'Guest phone is required' }
    }
    if (!MANUAL_BOOKING_SOURCES.includes(source as any)) {
      return { booking: null, payment: null, error: 'Invalid source' }
    }

    const start = startAt instanceof Date ? startAt : new Date(startAt)
    if (isNaN(start.getTime())) {
      return { booking: null, payment: null, error: 'Invalid start time' }
    }
    const now = new Date()
    if (start < now) {
      return { booking: null, payment: null, error: 'Cannot book past slots' }
    }

    const vendorContext = await getVendorContext(vendorUserId)
    if (!vendorContext) {
      return { booking: null, payment: null, error: 'Forbidden: no store found for this vendor' }
    }

    const service = await getPrisma().service.findUnique({
      where: { id: serviceId },
      select: {
        id: true,
        title: true,
        startingPrice: true,
        durationMins: true,
        isActive: true,
        status: true,
        depositAmount: true,
        bookingMode: true,
        category: { select: { policy: { select: { depositPct: true } } } },
        store: { select: { id: true, userId: true } },
      },
    })

    if (!service) {
      return { booking: null, payment: null, error: 'Service not found' }
    }
    if (!service.isActive || service.status !== 'PUBLISHED') {
      return { booking: null, payment: null, error: 'Service is not available for booking' }
    }
    if (service.store.id !== vendorContext.storeId) {
      return { booking: null, payment: null, error: 'Service does not belong to your store' }
    }

    const durationMins = Number(service.durationMins) || 60
    const endAt = new Date(start.getTime() + durationMins * 60 * 1000)
    const normalizedPhone = normalizeGhanaPhoneNumber(guestPhone) ?? guestPhone

    // Look up an existing customer by phone or email so manual bookings can
    // be attached to a known customer record.
    let customerId: string | null = null
    const lookupConditions: Array<Record<string, unknown>> = []
    if (guestPhone) {
      lookupConditions.push({ profile: { phone: guestPhone } })
      const normalized = normalizeGhanaPhoneNumber(guestPhone)
      if (normalized && normalized !== guestPhone) {
        lookupConditions.push({ profile: { phone: normalized } })
      }
    }
    if (guestEmail) {
      lookupConditions.push({ email: guestEmail })
    }
    if (lookupConditions.length > 0) {
      const customer = await getPrisma().user.findFirst({
        where: { OR: lookupConditions, role: 'CUSTOMER' },
        select: { id: true },
      })
      if (customer) customerId = customer.id
    }

    // Reuse an existing open slot for this service at this time if one exists.
    let slot = await getPrisma().bookingSlot.findFirst({
      where: {
        serviceId,
        startAt: start,
        status: 'AVAILABLE',
      },
      select: {
        id: true,
        serviceId: true,
        vendorId: true,
        storeId: true,
        startAt: true,
        endAt: true,
        capacity: true,
        bookedCount: true,
        price: true,
        currency: true,
        status: true,
      },
    })

    // Overlap guard: reject when another slot or booking occupies this time
    // range, unless the vendor explicitly overrides.
    const overlapSlot = await getPrisma().bookingSlot.findFirst({
      where: {
        serviceId,
        startAt: { lt: endAt },
        endAt: { gt: start },
        status: { in: ['AVAILABLE', 'FULLY_BOOKED'] },
        ...(slot ? { id: { not: slot.id } } : {}),
      },
      select: { id: true, startAt: true, endAt: true, status: true },
    })
    const overlapBooking = await getPrisma().booking.findFirst({
      where: {
        serviceId,
        startAt: { lt: endAt },
        endAt: { gt: start },
        status: { in: ['PENDING', 'CONFIRMED'] },
      },
      select: { id: true, startAt: true, endAt: true, status: true },
    })

    const hasOverlap = Boolean(overlapSlot || overlapBooking)
    if (hasOverlap && !override) {
      return {
        booking: null,
        payment: null,
        error: 'A slot or booking already exists for this time range',
      }
    }

    if (hasOverlap && override) {
      await createAuditLog({
        userId: vendorUserId,
        userRole: 'VENDOR',
        action: 'MANUAL_BOOKING_OVERRIDE',
        entityType: 'BOOKING',
        afterData: {
          serviceId,
          startAt: start.toISOString(),
          endAt: endAt.toISOString(),
          overlappingSlot: overlapSlot ? { id: overlapSlot.id, startAt: overlapSlot.startAt, endAt: overlapSlot.endAt } : null,
          overlappingBooking: overlapBooking ? { id: overlapBooking.id, startAt: overlapBooking.startAt, endAt: overlapBooking.endAt } : null,
          source,
        },
      }).catch((err) => logError('Failed to log manual booking override', err))
    }

    const totalAmount = service.startingPrice

    const txResult = await getPrisma().$transaction(async (tx) => {
      // Create a capacity-1 slot when none exists for this time.
      if (!slot) {
        const created = await tx.bookingSlot.create({
          data: {
            serviceId,
            vendorId: vendorUserId,
            storeId: vendorContext.storeId,
            startAt: start,
            endAt,
            capacity: 1,
            price: service.startingPrice,
            currency: 'GHS',
            status: 'AVAILABLE',
          },
        })
        slot = created
      }

      // Atomic slot update: take one spot only if capacity allows and slot is AVAILABLE.
      const updateResult = await tx.$executeRaw`
        UPDATE "booking_slots"
        SET "bookedCount" = "bookedCount" + 1
        WHERE id = ${slot.id}
          AND "bookedCount" < capacity
          AND status = 'AVAILABLE'
      `
      const rowsAffected = Number(updateResult)
      if (rowsAffected === 0) {
        return { slotNotAvailable: true }
      }

      // Manual bookings are paid in person/offline: no deposit hold, straight to CONFIRMED.
      const depositCalculation = {
        depositAmount: new Prisma.Decimal(0),
        balanceDue: totalAmount,
        depositType: 'NONE' as const,
      }
      const policySnapshot = buildPolicySnapshot(
        service as {
          depositAmount: Prisma.Decimal
          bookingMode: string
          category?: { policy?: { depositPct: number } | null } | null
        },
        depositCalculation as any
      )

      const newBooking = await tx.booking.create({
        data: {
          slotId: slot.id,
          serviceId,
          customerId,
          vendorId: vendorUserId,
          storeId: vendorContext.storeId,
          quantity: 1,
          totalAmount,
          currency: 'GHS',
          status: 'CONFIRMED',
          source: source as any,
          startAt: slot.startAt,
          endAt: slot.endAt,
          servicePrice: slot.price,
          depositAmount: new Prisma.Decimal(0),
          balanceDue: totalAmount,
          policySnapshot: policySnapshot as Prisma.InputJsonValue,
          guestPhone: normalizedPhone,
          guestName: guestName.trim(),
        },
      })

      await writeManualStatusHistory(
        tx,
        newBooking.id,
        'CONFIRMED',
        vendorUserId,
        'VENDOR',
        `Manual booking created and confirmed (${source})${notes ? ` - ${notes}` : ''}${override ? ' [time override]' : ''}`,
        { source, override, notes, createdBy: 'vendor', guestPhone: normalizedPhone }
      )

      const updatedSlot = await tx.bookingSlot.findUnique({
        where: { id: slot.id },
        select: { bookedCount: true, capacity: true },
      })
      if (updatedSlot && updatedSlot.bookedCount >= updatedSlot.capacity) {
        await tx.bookingSlot.update({
          where: { id: slot.id },
          data: { status: 'FULLY_BOOKED' },
        })
      }

      let payment = null
      if (Number(amountPaidOffline) > 0) {
        const amountDecimal = pesewasToGhs(Math.round(Number(amountPaidOffline) * 100))
        payment = await tx.bookingPayment.create({
          data: {
            bookingId: newBooking.id,
            type: 'DEPOSIT',
            amount: amountDecimal,
            currency: 'GHS',
            status: 'PAID',
            reference: `OFFLINE_${newBooking.id}`,
            paystackRef: null,
            method: OFFLINE_PAYMENT_METHOD,
            paidAt: new Date(),
          },
        })
      }

      return { slotNotAvailable: false, booking: newBooking, payment }
    }) as {
      slotNotAvailable: boolean
      booking?: any
      payment?: any
    }

    if (txResult.slotNotAvailable) {
      return { booking: null, payment: null, error: 'Slot is not available for booking' }
    }

    const booking = txResult.booking
    const payment = txResult.payment

    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.BOOKING_CONFIRMED,
        'Booking Confirmed',
        `Your manual booking for "${service.title}" has been confirmed.`
      ).catch(() => {})
    }
    await createNotification(
      vendorUserId,
      NotificationType.BOOKING_CONFIRMED,
      'Booking Confirmed',
    `A manual booking for your service "${service.title}" has been confirmed.`
    ).catch(() => {})

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Manual booking created', {
      bookingId: booking.id,
      serviceId,
      vendorId: vendorUserId,
      source,
      customerId,
      amountPaidOffline: amountPaidOffline > 0 ? amountPaidOffline : 0,
      override,
    })
    return { booking, payment }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error creating manual booking', error)
    return { booking: null, payment: null, error: 'Failed to create manual booking' }
  }
}
