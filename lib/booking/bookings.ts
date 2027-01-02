import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { randomUUID } from 'crypto'
import { PerformanceLogger } from '@/lib/performance'
import { logInfo, logError } from '@/lib/logger'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { initializePaystackPayment } from '@/lib/paystack'
import { normalizeGhanaPhoneNumber } from '@/lib/phone'
import { BOOKING_STATUSES, DISPUTE_REASONS, type BookingWithDetails, type CreateBookingInputInternal, ghsToPesewas } from './types'
import {
  validateTransition,
  TransitionContext,
  ActorTypeValue,
  getActorFromRole,
} from './state-machine'
import { getDisputeWindowHours, getDisputeResponseHours } from '@/lib/feature-flags'
import { calculateBookingDeposit, buildPolicySnapshot } from './deposit'
import {
  getMaxReschedules,
  getPolicyFields,
  hoursBeforeStart,
  minutesSinceStart,
  paidNotRefunded,
  type RefundAction,
  type RefundInputBooking,
} from './policy'
import {
  claimRefundBooking,
} from './refund-guard'
import { autoPauseStoreIfThresholdReached, countActivePenaltiesInWindow } from './penalty-pause'

export async function writeStatusHistory(
  tx: Prisma.TransactionClient,
  bookingId: string,
  fromStatus: string,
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

async function transitionBooking(
  bookingId: string,
  toStatus: string,
  actorId: string,
  actorRole: string,
  notes?: string,
  metadata?: Record<string, unknown>,
  additionalUpdates: Record<string, unknown> = {},
  perf?: PerformanceLogger
): Promise<{ booking: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        status: true,
        slotId: true,
        customerId: true,
        vendorId: true,
        source: true,
        checkedInAt: true,
        startAt: true,
        slot: { select: { id: true, startAt: true, service: { select: { title: true } } } },
        payments: { select: { status: true } },
        statusHistory: { select: { status: true } },
      },
    })

    if (!booking) {
      return { booking: null, error: 'Booking not found' }
    }

    const actorType = getActorFromRole(actorRole)

    const context: TransitionContext = {
      booking: {
        id: booking.id,
        status: booking.status as any,
        slotId: booking.slotId,
        customerId: booking.customerId,
        vendorId: booking.vendorId,
        startAt: booking.startAt,
        source: booking.source,
        checkedInAt: booking.checkedInAt,
        payments: booking.payments as any,
        slot: booking.slot as any,
      },
      actorId,
      actorRole: actorType,
      metadata,
    }

    const validation = validateTransition(booking.status as any, toStatus as any, actorType, context)
    if (!validation.valid) {
      return { booking: null, error: validation.error }
    }

    const updatedBooking = await getPrisma().$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id: bookingId },
        data: {
          status: toStatus as any,
          ...additionalUpdates,
        },
        include: {
          slot: { select: { id: true, startAt: true, endAt: true } },
          service: { select: { id: true, title: true } },
          customer: { select: { id: true, email: true } },
          vendor: { select: { id: true, email: true } },
        },
      })

      await writeStatusHistory(tx, bookingId, booking.status, toStatus, actorId, actorType, notes, metadata)

      return updated
    })

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking transitioned', { bookingId, from: booking.status, to: toStatus, actorId, actorType })
    return { booking: updatedBooking }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error transitioning booking', error)
    return { booking: null, error: 'Failed to transition booking' }
  }
}

export async function createBooking(
  input: CreateBookingInputInternal,
  perf?: PerformanceLogger
): Promise<{ booking: any; payment: any; authorizationUrl?: string; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const { slotId, customerId, quantity = 1, guestPhone, guestName, customerAddress, sourceProductId } = input

    const slot = await getPrisma().bookingSlot.findUnique({
      where: { id: slotId },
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
        service: { select: { title: true } },
      },
    })

    if (!slot) {
      return { booking: null, payment: null, error: 'Slot not found' }
    }

    if (slot.status !== 'AVAILABLE') {
      return { booking: null, payment: null, error: 'Slot is not available for booking' }
    }

    if (slot.startAt < new Date()) {
      return { booking: null, payment: null, error: 'Cannot book past slots' }
    }

    const availableCount = slot.capacity - slot.bookedCount
    if (quantity > availableCount) {
      return { booking: null, payment: null, error: `Only ${availableCount} spots available` }
    }

    if (quantity < 1) {
      return { booking: null, payment: null, error: 'Quantity must be at least 1' }
    }

    const totalAmount = slot.price.mul(quantity)

    const depositCalculation = await calculateBookingDeposit(slot.serviceId, totalAmount, quantity)

    const existingBooking = await getPrisma().booking.findFirst({
      where: {
        slotId,
        customerId,
        status: { in: ['PENDING', 'CONFIRMED'] },
      },
    })

    if (existingBooking) {
      return { booking: null, payment: null, error: 'You already have a booking for this slot' }
    }

    const reference = `BKG-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`

    const serviceForSnapshot = await getPrisma().service.findUnique({
      where: { id: slot.serviceId },
      select: {
        depositAmount: true,
        bookingMode: true,
        bookingEnabled: true,
        category: { select: { policy: { select: { depositPct: true } } } },
      },
    })

    if (!serviceForSnapshot?.bookingEnabled) {
      return { booking: null, payment: null, error: 'Service is not booking-enabled' }
    }

    const { count: activePenaltyCount, threshold: penaltyThreshold } = await countActivePenaltiesInWindow(slot.storeId)
    if (activePenaltyCount >= penaltyThreshold) {
      return {
        booking: null,
        payment: null,
        error: 'This store is not accepting new bookings at the moment. Please try again later.',
      }
    }

    const policySnapshot = serviceForSnapshot
      ? buildPolicySnapshot(serviceForSnapshot, depositCalculation)
      : { depositType: depositCalculation.depositType, calculatedAt: new Date().toISOString() }

    const txResult = await getPrisma().$transaction(async (tx) => {
      const updateResult = await tx.$executeRaw`
        UPDATE "booking_slots"
        SET "bookedCount" = "bookedCount" + ${quantity}
        WHERE id = ${slotId}
          AND "bookedCount" < capacity
          AND status = 'AVAILABLE'
      `
      const rowsAffected = Number(updateResult)
      if (rowsAffected === 0) {
        return { slotNotAvailable: true }
      }

      const initialStatus = depositCalculation.depositAmount.isZero() && serviceForSnapshot?.bookingMode === 'INSTANT'
        ? 'CONFIRMED'
        : 'PENDING'

      const newBooking = await tx.booking.create({
        data: {
          slotId,
          serviceId: slot.serviceId,
          customerId,
          vendorId: slot.vendorId,
          storeId: slot.storeId,
          quantity,
          totalAmount,
          currency: slot.currency,
          status: initialStatus,
          startAt: slot.startAt,
          endAt: slot.endAt,
          servicePrice: slot.price,
          depositAmount: depositCalculation.depositAmount,
          balanceDue: depositCalculation.balanceDue,
          policySnapshot: policySnapshot as Prisma.InputJsonValue,
          guestPhone: guestPhone ? normalizeGhanaPhoneNumber(guestPhone) ?? guestPhone : null,
          guestName,
          customerAddress: customerAddress?.trim() || null,
          sourceProductId: sourceProductId || null,
        },
      })

      await tx.bookingStatusHistory.create({
        data: {
          bookingId: newBooking.id,
          status: initialStatus,
          changedBy: customerId,
          actorType: 'CUSTOMER',
          notes: initialStatus === 'CONFIRMED' ? 'Booking created and confirmed (no deposit required)' : 'Booking created',
        },
      })

      const updatedSlot = await tx.bookingSlot.findUnique({
        where: { id: slotId },
        select: { bookedCount: true, capacity: true },
      })

      if (updatedSlot && updatedSlot.bookedCount >= updatedSlot.capacity) {
        await tx.bookingSlot.update({
          where: { id: slotId },
          data: { status: 'FULLY_BOOKED' },
        })
      }

      return { slotNotAvailable: false, booking: newBooking, initialStatus }
    }) as { slotNotAvailable: boolean; booking?: any; initialStatus?: string }

    if (txResult.slotNotAvailable) {
      return { booking: null, payment: null, error: 'Slot is not available for booking' }
    }

    const booking = txResult.booking
    const initialStatus = txResult.initialStatus ?? 'PENDING'

    let payment = null
    let paystackAuthUrl: string | undefined

    if (depositCalculation.depositAmount.isZero() && initialStatus === 'CONFIRMED') {
      await createNotification(
        customerId,
        NotificationType.BOOKING_CONFIRMED,
        'Booking Confirmed',
        `Your booking for "${slot.service.title}" has been confirmed. No deposit required.`
      )

      await createNotification(
        slot.vendorId,
        NotificationType.BOOKING_CONFIRMED,
        'Booking Confirmed',
        `A booking for your service "${slot.service.title}" has been confirmed.`
      )
    } else {
      const paymentReference = `PAY-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`

      const paystackResponse = await initializePaystackPayment(
        (await getPrisma().user.findUnique({ where: { id: customerId }, select: { email: true } }))?.email || '',
        ghsToPesewas(depositCalculation.depositAmount),
        paymentReference,
        `${process.env.NEXT_PUBLIC_APP_URL}/bookings/${booking.id}`,
        {
          type: 'booking',
          bookingId: booking.id,
          slotId,
          serviceId: slot.serviceId,
          customerId,
          vendorId: slot.vendorId,
        }
      )

      payment = await getPrisma().bookingPayment.create({
        data: {
          bookingId: booking.id,
          type: 'DEPOSIT',
          amount: depositCalculation.depositAmount,
          currency: slot.currency,
          status: 'PENDING',
          reference: paymentReference,
          paystackRef: paystackResponse.data.reference,
          authorizationUrl: paystackResponse.data.authorization_url,
        },
      })

      paystackAuthUrl = paystackResponse.data.authorization_url

      await createNotification(
        customerId,
        NotificationType.BOOKING_CREATED,
        'Booking Request Submitted',
        `Your booking request for "${slot.service.title}" has been submitted. Complete payment to confirm.`
      )

      await createNotification(
        slot.vendorId,
        NotificationType.BOOKING_CREATED,
        'New Booking Request',
        `A new booking request has been received for your service "${slot.service.title}".`
      )
    }

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking created', { bookingId: booking.id, slotId, customerId, totalAmount: totalAmount.toString(), depositAmount: depositCalculation.depositAmount.toString(), initialStatus })
    return { booking, payment, authorizationUrl: paystackAuthUrl }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error creating booking', error)
    return { booking: null, payment: null, error: 'Failed to create booking' }
  }
}

export async function getBookingById(bookingId: string, perf?: PerformanceLogger): Promise<BookingWithDetails | null> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      include: {
        slot: {
          select: {
            id: true,
            startAt: true,
            endAt: true,
            capacity: true,
            price: true,
            currency: true,
            status: true,
          },
        },
        service: { select: { id: true, title: true, slug: true, thumbnail: true, bookingMode: true } },
        customer: {
          select: {
            id: true,
            email: true,
            profile: { select: { firstName: true, lastName: true, avatar: true } },
          },
        },
        vendor: {
          select: {
            id: true,
            email: true,
            profile: { select: { firstName: true, lastName: true, avatar: true } },
          },
        },
        store: { select: { id: true, name: true, slug: true, isVerified: true } },
        payments: {
          select: {
            id: true,
            amount: true,
            currency: true,
            status: true,
            type: true,
            reference: true,
            paystackRef: true,
            authorizationUrl: true,
            paidAt: true,
          },
        },
        statusHistory: {
          select: {
            id: true,
            status: true,
            changedBy: true,
            actorType: true,
            notes: true,
            metadata: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    })

    perf?.markPrismaEnd(prismaPerfStart)
    return booking as BookingWithDetails | null
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error fetching booking', error)
    throw error
  }
}

export async function getBookings(
  filters: {
    customerId?: string
    vendorId?: string
    storeId?: string
    serviceId?: string
    status?: string[]
    startAtFrom?: Date
    startAtTo?: Date
    page?: number
    limit?: number
  },
  perf?: PerformanceLogger
): Promise<{ bookings: any[]; total: number; totalPages: number }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const {
      customerId,
      vendorId,
      storeId,
      serviceId,
      status,
      startAtFrom,
      startAtTo,
      page = 1,
      limit = 20,
    } = filters

    const where: Prisma.BookingWhereInput = {}

    if (customerId) where.customerId = customerId
    if (vendorId) where.vendorId = vendorId
    if (storeId) where.storeId = storeId
    if (serviceId) where.serviceId = serviceId
    if (status && status.length > 0) where.status = { in: status as any }
    if (startAtFrom || startAtTo) {
      where.startAt = {}
      if (startAtFrom) where.startAt.gte = startAtFrom
      if (startAtTo) where.startAt.lte = startAtTo
    }

    const skip = (page - 1) * limit

    const [bookings, total] = await Promise.all([
      getPrisma().booking.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          slot: { select: { id: true, startAt: true, endAt: true, price: true, currency: true } },
          service: { select: { id: true, title: true, slug: true, thumbnail: true } },
          customer: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true, avatar: true } } } },
          vendor: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true, avatar: true } } } },
          store: { select: { id: true, name: true, slug: true } },
          payments: { select: { id: true, amount: true, currency: true, status: true, reference: true, paystackRef: true, authorizationUrl: true, paidAt: true } },
        },
      }),
      getPrisma().booking.count({ where }),
    ])

    perf?.markPrismaEnd(prismaPerfStart)

    const totalPages = Math.ceil(total / limit)
    return { bookings, total, totalPages }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error fetching bookings', error)
    throw error
  }
}

export async function confirmBooking(bookingId: string, perf?: PerformanceLogger): Promise<{ booking: any; error?: string }> {
  return transitionBooking(
    bookingId,
    'CONFIRMED',
    'system',
    'SYSTEM',
    'Payment confirmed, booking confirmed',
    { confirmedAt: new Date() },
    { confirmedAt: new Date() },
    perf
  )
}

/**
 * Sanitize a user-supplied cancellation reason so it cannot be confused with
 * system-generated vendor-cancellation reasons. detectOwed treats any reason
 * starting with "Cancelled by vendor" or "Declined by vendor" as VENDOR_CANCEL
 * (100% owed). If a customer or vendor could type those prefixes themselves,
 * they could trigger a false 100%-owed refund.
 */
function sanitizeCancellationReason(reason?: string): string | undefined {
  if (!reason) return reason
  const trimmed = reason.trim()
  const vendorPrefixes = ['Cancelled by vendor', 'Declined by vendor']
  for (const prefix of vendorPrefixes) {
    if (trimmed.startsWith(prefix)) {
      return undefined
    }
  }
  return trimmed
}

export async function cancelBooking(
  bookingId: string,
  userId: string,
  role: string,
  reason?: string,
  perf?: PerformanceLogger,
  preview = false
): Promise<{ booking: any; error?: string; refundPreview?: { refundPct: number; refundAmount: number; reason: string } }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        slotId: true,
        storeId: true,
        customerId: true,
        vendorId: true,
        quantity: true,
        status: true,
        startAt: true,
        policySnapshot: true,
        slot: { select: { startAt: true, service: { select: { title: true } } } },
        payments: { select: { id: true, status: true, amount: true, refundedAmount: true, unapplied: true } },
      },
    })

    if (!booking) {
      return { booking: null, error: 'Booking not found' }
    }

    if (role === 'CUSTOMER' && booking.customerId !== userId) {
      return { booking: null, error: 'Forbidden' }
    }

    if (role === 'VENDOR' && booking.vendorId !== userId) {
      return { booking: null, error: 'Forbidden' }
    }

    if (new Date(booking.startAt) <= new Date()) {
      return { booking: null, error: 'Cannot cancel past bookings' }
    }

    if (preview) {
      const action: RefundAction = role === 'VENDOR' ? 'VENDOR_CANCEL' : 'CUSTOMER_CANCEL'
      const { computeRefund } = await import('./policy')
      const refundResult = computeRefund(
        {
          id: booking.id,
          storeId: booking.storeId,
          startAt: booking.startAt,
          policySnapshot: booking.policySnapshot,
          payments: booking.payments as any,
        },
        action,
        new Date()
      )
      return {
        booking: null,
        refundPreview: {
          refundPct: refundResult.refundPct,
          refundAmount: refundResult.refundAmount.toNumber(),
          reason: refundResult.reason,
        },
      }
    }

    const safeReason = sanitizeCancellationReason(reason)

    let storedReason: string
    if (role === 'VENDOR') {
      if (reason) {
        storedReason = reason.startsWith('Cancelled by vendor') ? reason : `Cancelled by vendor: ${reason}`
      } else {
        storedReason = 'Cancelled by vendor'
      }
    } else {
      storedReason = safeReason || 'Cancelled by customer'
    }

    const result = await transitionBooking(
      bookingId,
      'CANCELLED',
      userId,
      role,
      storedReason,
      { cancelledAt: new Date(), cancellationReason: storedReason },
      { cancelledAt: new Date(), cancellationReason: storedReason },
      perf
    )

    if (result.error) {
      perf?.markPrismaEnd(prismaPerfStart)
      return result
    }

    // Record the amount due in the refund claim intent. Refunds are manual at
    // launch: no Paystack call, no transition to REFUNDED here. Admins are
    // notified and mark the refund separately via the mark-refunded endpoint.
    const action: RefundAction = role === 'VENDOR' ? 'VENDOR_CANCEL' : 'CUSTOMER_CANCEL'
    const refundReason = reason || (role === 'CUSTOMER' ? 'Cancelled by customer' : 'Cancelled by vendor')

    const payable = paidNotRefunded(booking.payments as any)
    const amountDueGhs = Number(payable.toNumber())

    const claimToken = `refund-${bookingId}-${randomUUID()}`
    const intent = {
      outcome: 'CANCEL',
      amountDueGhs,
      reason: refundReason,
      claimToken,
      claimedAt: new Date().toISOString(),
    }
    const claim = await claimRefundBooking(bookingId, intent)
    if (!claim.claimed) {
      logInfo('Cancellation refund already being processed for this booking', { bookingId, action })
      return result
    }

    let vendorPenaltyCreated = false
    await getPrisma().$transaction(async (tx) => {
      await tx.bookingSlot.update({
        where: { id: booking.slotId },
        data: {
          bookedCount: { decrement: booking.quantity },
          status: 'AVAILABLE',
        },
      })

      if (action === 'VENDOR_CANCEL') {
        const createResult = await tx.vendorPenalty.createMany({
          data: [
            {
              storeId: booking.storeId,
              bookingId: booking.id,
              type: 'VENDOR_CANCEL',
              status: 'ACTIVE',
              note: `Vendor cancelled booking ${booking.id}${reason ? `: ${reason}` : ''}`,
            },
          ],
          skipDuplicates: true,
        })
        vendorPenaltyCreated = Boolean(createResult.count)
      }
    })

    if (vendorPenaltyCreated) {
      try {
        await autoPauseStoreIfThresholdReached(booking.storeId)
      } catch (error) {
        logError('Auto-pause after vendor cancel failed', error)
      }
    }

    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.BOOKING_CANCELLED,
        'Cancellation Recorded',
        `Your booking for "${booking.slot?.service?.title || 'service'}" has been cancelled. A refund of GHS ${amountDueGhs.toFixed(2)} is due and will be processed.`
      )
    }
    if (booking.vendorId) {
      await createNotification(
        booking.vendorId,
        NotificationType.BOOKING_CANCELLED,
        'Cancellation Recorded',
        `A booking for your service "${booking.slot?.service?.title || 'service'}" has been cancelled. A refund of GHS ${amountDueGhs.toFixed(2)} is due and will be processed.`
      )
    }

    await createNotification(
      'system',
      NotificationType.SYSTEM_ALERT,
      'Refund Due',
      `Booking ${booking.id} (${booking.customerId ? booking.customerId : 'unknown customer'}): GHS ${amountDueGhs.toFixed(2)} refund due for ${refundReason}.`
    )

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking cancelled', { bookingId, action, role, amountDueGhs })
    return result
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error cancelling booking', error)
    return { booking: null, error: 'Failed to cancel booking' }
  }
}

export async function completeBooking(bookingId: string, vendorId: string, perf?: PerformanceLogger): Promise<{ booking: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      select: { id: true, vendorId: true },
    })

    if (!booking) {
      return { booking: null, error: 'Booking not found' }
    }

    if (booking.vendorId !== vendorId) {
      return { booking: null, error: 'Forbidden' }
    }

    // RESCHEDULED -> COMPLETED is allowed for the same roles as
    // CONFIRMED -> COMPLETED (VENDOR, ADMIN). An ONLINE rescheduled booking
    // carries the same check-in guard: it must be checked in before completion.
    // No fake CONFIRMED step is written; the history records RESCHEDULED -> COMPLETED.
    return transitionBooking(
      bookingId,
      'COMPLETED',
      vendorId,
      'VENDOR',
      'Service completed by vendor',
      { completedAt: new Date() },
      { completedAt: new Date() },
      perf
    )
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error completing booking', error)
    return { booking: null, error: 'Failed to complete booking' }
  }
}

export async function checkInBooking(
  bookingId: string,
  vendorId: string,
  perf?: PerformanceLogger
): Promise<{ booking: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      include: {
        slot: { select: { id: true, startAt: true } },
        statusHistory: { select: { status: true, actorType: true, createdAt: true } },
      },
    })

    if (!booking) {
      return { booking: null, error: 'Booking not found' }
    }

    if (booking.vendorId !== vendorId) {
      return { booking: null, error: 'Forbidden' }
    }

    // State machine rules: only a confirmed booking (or one rescheduled onto a
    // paid slot) whose start time has arrived can be checked in (started) by the
    // vendor. A PENDING booking — unpaid, or a REQUEST request not yet approved —
    // must never be checked in, because it is not confirmed-like.
    if (booking.status === 'PENDING' || !isConfirmedLike(booking.status)) {
      return { booking: null, error: 'Only confirmed bookings can be checked in' }
    }

    if (new Date(booking.startAt) > new Date()) {
      return { booking: null, error: 'Cannot check in before the booking start time' }
    }

    const now = new Date()
    const updatedBooking = await getPrisma().$transaction(async (tx) => {
      const updated = await tx.booking.update({
        where: { id: bookingId },
        data: { checkedInAt: now },
        include: {
          slot: { select: { id: true, startAt: true, endAt: true } },
          service: { select: { id: true, title: true } },
          customer: { select: { id: true, email: true } },
          vendor: { select: { id: true, email: true } },
        },
      })

      await writeStatusHistory(tx, bookingId, booking.status, booking.status, vendorId, 'VENDOR', 'Vendor checked in / started service', {
        checkedInAt: now,
      })

      return updated
    })

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking checked in', { bookingId, vendorId, checkedInAt: now })
    return { booking: updatedBooking }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error checking in booking', error)
    return { booking: null, error: 'Failed to check in booking' }
  }
}

export async function markNoShow(
  bookingId: string,
  vendorId: string,
  perf?: PerformanceLogger,
  action: RefundAction = 'CUSTOMER_NO_SHOW'
): Promise<{ booking: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        storeId: true,
        customerId: true,
        vendorId: true,
        status: true,
        startAt: true,
        policySnapshot: true,
        payments: { select: { id: true, status: true, amount: true, refundedAmount: true, unapplied: true } },
        slot: { select: { startAt: true, service: { select: { title: true } } } },
      },
    })

    if (!booking) {
      return { booking: null, error: 'Booking not found' }
    }

    if (booking.vendorId !== vendorId) {
      return { booking: null, error: 'Forbidden' }
    }

    if (booking.status === 'PENDING' || !isConfirmedLike(booking.status)) {
      return { booking: null, error: 'Only confirmed bookings can be marked as no-show' }
    }

    if (new Date(booking.startAt) > new Date()) {
      return { booking: null, error: 'Cannot mark future bookings as no-show' }
    }

    const policy = getPolicyFields(booking.policySnapshot)
    if (minutesSinceStart(booking, new Date()) < policy.lateArrivalMins) {
      return {
        booking: null,
        error: `Cannot mark no-show before ${policy.lateArrivalMins} minutes past the start time`,
      }
    }

    const result = await transitionBooking(
      bookingId,
      'NO_SHOW',
      vendorId,
      'VENDOR',
      'Customer did not show up',
      { noShowAt: new Date() },
      { noShowAt: new Date() },
      perf
    )

    if (result.error) {
      perf?.markPrismaEnd(prismaPerfStart)
      return result
    }

    // Record the amount due in the refund claim intent. Refunds are manual at
    // launch: no Paystack call, no transition to REFUNDED here. Admins are
    // notified and mark the refund separately via the mark-refunded endpoint.
    const payable = paidNotRefunded(booking.payments as any)
    const amountDueGhs = Number(payable.toNumber())

    const claimToken = `refund-${bookingId}-${randomUUID()}`
    const intent = {
      outcome: action,
      amountDueGhs,
      reason: 'Customer did not show up',
      claimToken,
      claimedAt: new Date().toISOString(),
    }
    const claim = await claimRefundBooking(bookingId, intent)
    if (!claim.claimed) {
      logInfo('No-show refund already being processed for this booking', { bookingId, action })
      return result
    }

    let providerNoShowPenaltyCreated = false
    if (action === 'PROVIDER_NO_SHOW') {
      const createResult = await getPrisma().vendorPenalty.createMany({
        data: [
          {
            storeId: booking.storeId,
            bookingId: booking.id,
            type: 'PROVIDER_NO_SHOW',
            status: 'ACTIVE',
            note: 'Provider no-show for booking; customer refunded per policy',
          },
        ],
        skipDuplicates: true,
      })
      providerNoShowPenaltyCreated = Boolean(createResult.count)
    }

    if (providerNoShowPenaltyCreated) {
      try {
        await autoPauseStoreIfThresholdReached(booking.storeId)
      } catch (error) {
        logError('Auto-pause after no-show failed', error)
      }
    }

    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.BOOKING_CANCELLED,
        'Booking Marked as No-Show',
        `Your booking for "${booking.slot?.service?.title || 'service'}" was marked as no-show. A refund of GHS ${amountDueGhs.toFixed(2)} is due and will be processed.`
      )
    }
    if (booking.vendorId) {
      await createNotification(
        booking.vendorId,
        NotificationType.BOOKING_CANCELLED,
        'Booking Marked as No-Show',
        `A booking for your service "${booking.slot?.service?.title || 'service'}" was marked as no-show. A refund of GHS ${amountDueGhs.toFixed(2)} is due and will be processed.`
      )
    }

    await createNotification(
      'system',
      NotificationType.SYSTEM_ALERT,
      'Refund Due',
      `Booking ${booking.id}: GHS ${amountDueGhs.toFixed(2)} refund due for no-show (${action}).`
    )

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking marked no-show', { bookingId, vendorId, action, amountDueGhs })
    return result
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error marking no-show', error)
    return { booking: null, error: 'Failed to mark no-show' }
  }
}

// A booking acts like a confirmed one for vendor actions (check-in, no-show)
// only when it is CONFIRMED or RESCHEDULED, and rescheduling is refused for
// PENDING so a RESCHEDULED booking is always payable.
export function isConfirmedLike(status: string): boolean {
  return status === 'CONFIRMED' || status === 'RESCHEDULED'
}

export async function rescheduleBooking(
  bookingId: string,
  userId: string,
  role: string,
  newSlotId: string,
  perf?: PerformanceLogger
): Promise<{ booking: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      include: {
        slot: { select: { id: true, startAt: true, service: { select: { title: true } } } },
        payments: { select: { status: true } },
        statusHistory: { select: { status: true } },
      },
    })

    if (!booking) {
      return { booking: null, error: 'Booking not found' }
    }

    const newSlot = await getPrisma().bookingSlot.findUnique({
      where: { id: newSlotId },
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
        service: { select: { title: true } },
      },
    })

    if (!newSlot) {
      return { booking: null, error: 'New slot not found' }
    }

    if (newSlot.status !== 'AVAILABLE') {
      return { booking: null, error: 'New slot is not available for booking' }
    }

    if (newSlot.startAt < new Date()) {
      return { booking: null, error: 'Cannot reschedule to past slots' }
    }

    const availableCount = newSlot.capacity - newSlot.bookedCount
    if (booking.quantity > availableCount) {
      return { booking: null, error: `Only ${availableCount} spots available in new slot` }
    }

    if (newSlot.serviceId !== booking.serviceId) {
      return { booking: null, error: 'New slot must be for the same service' }
    }

    const policy = getPolicyFields(booking.policySnapshot)
    const rescheduleHours = hoursBeforeStart(booking as unknown as RefundInputBooking, new Date())
    if (rescheduleHours < policy.rescheduleWindowHours) {
      return {
        booking: null,
        error: `Reschedule must be requested at least ${policy.rescheduleWindowHours} hours before start`,
      }
    }

    // Only a genuinely payable booking can be rescheduled. A PENDING booking is
    // unpaid, or a REQUEST request the vendor has not approved, so rescheduling
    // it must not let it skip payment/approval: it is refused outright rather
    // than being rescheduled and later treated as confirmed-like. CANCELLED,
    // COMPLETED, NO_SHOW and other non-payable statuses are refused as well.
    if (!isConfirmedLike(booking.status)) {
      return { booking: null, error: 'Only confirmed bookings can be rescheduled' }
    }

    const maxReschedules = getMaxReschedules()
    const rescheduleCount = (booking.statusHistory ?? []).filter((h) => h.status === 'RESCHEDULED').length
    if (rescheduleCount >= maxReschedules) {
      return { booking: null, error: `Maximum ${maxReschedules} reschedules reached for this booking` }
    }

    const actorType = getActorFromRole(role)

    const context: TransitionContext = {
      booking: {
        id: booking.id,
        status: booking.status as any,
        slotId: booking.slotId,
        customerId: booking.customerId,
        vendorId: booking.vendorId,
        startAt: booking.startAt,
        source: booking.source,
        checkedInAt: booking.checkedInAt,
        payments: booking.payments as any,
        slot: booking.slot as any,
      },
      actorId: userId,
      actorRole: actorType,
    }

    const validation = validateTransition(booking.status as any, 'RESCHEDULED', actorType, context)
    if (!validation.valid) {
      return { booking: null, error: validation.error }
    }

    const txResult = await getPrisma().$transaction(async (tx) => {
      // Free the old slot first
      await tx.bookingSlot.update({
        where: { id: booking.slotId },
        data: {
          bookedCount: { decrement: booking.quantity },
          status: 'AVAILABLE',
        },
      })

      // Atomically take the new slot: increment bookedCount only if capacity allows and slot is AVAILABLE
      const updateResult = await tx.$executeRaw`
        UPDATE "booking_slots"
        SET "bookedCount" = "bookedCount" + ${booking.quantity}
        WHERE id = ${newSlotId}
          AND "bookedCount" < capacity
          AND status = 'AVAILABLE'
      `
      const rowsAffected = Number(updateResult)
      if (rowsAffected === 0) {
        return { slotNotAvailable: true }
      }

      const updatedSlot = await tx.bookingSlot.findUnique({
        where: { id: newSlotId },
        select: { bookedCount: true, capacity: true },
      })

      if (updatedSlot && updatedSlot.bookedCount >= updatedSlot.capacity) {
        await tx.bookingSlot.update({
          where: { id: newSlotId },
          data: { status: 'FULLY_BOOKED' },
        })
      }

      const updated = await tx.booking.update({
        where: { id: bookingId },
        data: {
          status: 'RESCHEDULED',
          slotId: newSlotId,
          startAt: newSlot.startAt,
          endAt: newSlot.endAt,
          servicePrice: newSlot.price,
          totalAmount: newSlot.price.mul(booking.quantity),
          rescheduledAt: new Date(),
          checkedInAt: null,
          reminderSentAt: null,
          stuckNudgeAt: null,
        },
        include: {
          slot: { select: { id: true, startAt: true, endAt: true } },
          service: { select: { id: true, title: true } },
          customer: { select: { id: true, email: true } },
          vendor: { select: { id: true, email: true } },
        },
      })

      await writeStatusHistory(
        tx,
        bookingId,
        booking.status,
        'RESCHEDULED',
        userId,
        actorType,
        `Rescheduled from slot ${booking.slotId} to ${newSlotId}`,
        { oldSlotId: booking.slotId, newSlotId }
      )

      return { slotNotAvailable: false, booking: updated }
    }) as { slotNotAvailable: boolean; booking?: any }

    if (txResult.slotNotAvailable) {
      return { booking: null, error: 'New slot is not available for booking' }
    }

    const updatedBooking = txResult.booking

    const serviceTitle = booking.slot?.service?.title || 'service'
    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.BOOKING_CONFIRMED,
        'Booking Rescheduled',
        `Your booking for "${serviceTitle}" has been rescheduled.`
      )
    }

    await createNotification(
      booking.vendorId,
      NotificationType.BOOKING_CONFIRMED,
      'Booking Rescheduled',
      `A booking for your service "${serviceTitle}" has been rescheduled.`
    )

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking rescheduled', { bookingId, oldSlotId: booking.slotId, newSlotId, userId })
    return { booking: updatedBooking }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error rescheduling booking', error)
    return { booking: null, error: 'Failed to reschedule booking' }
  }
}

export async function disputeBooking(
  bookingId: string,
  userId: string,
  role: string,
  reason: string,
  description?: string,
  evidenceUrls?: string[],
  perf?: PerformanceLogger
): Promise<{ booking: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    // Only customers can open disputes
    if (role !== 'CUSTOMER') {
      return { booking: null, error: 'Forbidden: Only customers can open disputes' }
    }

    if (!DISPUTE_REASONS.includes(reason as any)) {
      return { booking: null, error: 'Invalid dispute reason' }
    }

    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        serviceId: true,
        slotId: true,
        customerId: true,
        vendorId: true,
        quantity: true,
        status: true,
        startAt: true,
        source: true,
        checkedInAt: true,
        completedAt: true,
        noShowAt: true,
        policySnapshot: true,
        slot: { select: { id: true, startAt: true, service: { select: { title: true } } } },
        statusHistory: { select: { status: true } },
        payments: { select: { status: true } },
        dispute: true,
      },
    })

    if (!booking) {
      return { booking: null, error: 'Booking not found' }
    }

    // Only COMPLETED or NO_SHOW bookings can be disputed
    if (!['COMPLETED', 'NO_SHOW'].includes(booking.status as string)) {
      return { booking: null, error: `Cannot dispute booking with status ${booking.status}` }
    }

    // Time window check
    const windowHours = getDisputeWindowHours()
    const windowMs = windowHours * 60 * 60 * 1000
    const referenceTime = booking.status === 'COMPLETED' ? booking.completedAt : booking.noShowAt
    if (!referenceTime || Date.now() - new Date(referenceTime).getTime() > windowMs) {
      return {
        booking: null,
        error: `Dispute window of ${windowHours} hours has expired. Please contact support.`,
      }
    }

    const actorType = getActorFromRole(role)

    const context: TransitionContext = {
      booking: {
        id: booking.id,
        status: booking.status as any,
        slotId: booking.slotId,
        customerId: booking.customerId,
        vendorId: booking.vendorId,
        startAt: booking.startAt,
        source: booking.source,
        checkedInAt: booking.checkedInAt,
        completedAt: booking.completedAt || undefined,
        noShowAt: booking.noShowAt || undefined,
        slot: booking.slot as any,
      },
      actorId: userId,
      actorRole: actorType,
    }

    const validation = validateTransition(booking.status as any, 'DISPUTED', actorType, context)
    if (!validation.valid) {
      return { booking: null, error: validation.error }
    }

    // If a dispute already exists, the vendor is responding (not opening)
    if (booking.dispute) {
      const updated = await getPrisma().$transaction(async (tx) => {
        const updatedDispute = await tx.bookingDispute.update({
          where: { id: booking.dispute!.id },
          data: {
            vendorResponse: description ?? null,
            status: 'UNDER_REVIEW',
          },
        })

        const updatedBooking = await tx.booking.update({
          where: { id: bookingId },
          data: { status: 'DISPUTED', disputedAt: new Date() },
          include: {
            slot: { select: { id: true, startAt: true, endAt: true } },
            service: { select: { id: true, title: true } },
            customer: { select: { id: true, email: true } },
            vendor: { select: { id: true, email: true } },
          },
        })

        await writeStatusHistory(
          tx,
          bookingId,
          booking.status,
          'DISPUTED',
          userId,
          actorType,
          `Dispute responded: ${reason}`,
          { reason, description }
        )

        return { booking: updatedBooking, dispute: updatedDispute }
      })

      const otherPartyId = booking.customerId
      if (otherPartyId) {
        await createNotification(
          otherPartyId,
          NotificationType.BOOKING_CANCELLED,
          'Dispute Response',
          `The vendor has responded to the dispute for booking "${booking.slot?.service?.title || 'service'}".`
        )
      }

      perf?.markPrismaEnd(prismaPerfStart)
      logInfo('Dispute responded', { bookingId, userId })
      return { booking: updated.booking }
    }

    // Open a new dispute (customer only)
    const updatedBooking = await getPrisma().$transaction(async (tx) => {
      const dispute = await tx.bookingDispute.create({
        data: {
          bookingId,
          reason,
          status: 'OPEN',
          customerClaim: description ?? null,
          vendorResponse: null,
        },
      })

      if (evidenceUrls && evidenceUrls.length > 0) {
        await tx.bookingDisputeEvidence.createMany({
          data: evidenceUrls.map((url) => ({
            disputeId: dispute.id,
            uploadedById: userId,
            url,
          })),
        })
      }

      const updated = await tx.booking.update({
        where: { id: bookingId },
        data: {
          status: 'DISPUTED',
          disputedAt: new Date(),
        },
        include: {
          slot: { select: { id: true, startAt: true, endAt: true } },
          service: { select: { id: true, title: true } },
          customer: { select: { id: true, email: true } },
          vendor: { select: { id: true, email: true } },
        },
      })

      await writeStatusHistory(
        tx,
        bookingId,
        booking.status,
        'DISPUTED',
        userId,
        actorType,
        `Dispute opened: ${reason}`,
        { reason, description }
      )

      return updated
    })

    const otherPartyId = booking.vendorId
    if (otherPartyId) {
      await createNotification(
        otherPartyId,
        NotificationType.BOOKING_CANCELLED,
        'Booking Disputed',
        `A dispute has been opened for booking "${booking.slot?.service?.title || 'service'}". Reason: ${reason}`
      )
    }

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking disputed', { bookingId, userId, reason })
    return { booking: updatedBooking }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error disputing booking', error)
    return { booking: null, error: 'Failed to dispute booking' }
  }
}

export async function respondToDispute(
  bookingId: string,
  userId: string,
  role: string,
  response: string,
  evidenceUrls?: string[],
  perf?: PerformanceLogger
): Promise<{ booking: any; dispute: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    // Only vendors can respond to disputes on their own bookings
    if (role !== 'VENDOR') {
      return { booking: null, dispute: null, error: 'Forbidden: Only vendors can respond to disputes' }
    }

    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        vendorId: true,
        customerId: true,
        status: true,
        dispute: {
          select: {
            id: true,
            status: true,
            vendorResponse: true,
            createdAt: true,
          },
        },
        slot: { select: { service: { select: { title: true } } } },
        customer: { select: { id: true, email: true } },
        vendor: { select: { id: true, email: true } },
      },
    })

    if (!booking) {
      return { booking: null, dispute: null, error: 'Booking not found' }
    }

    if (booking.vendorId !== userId) {
      return { booking: null, dispute: null, error: 'Forbidden: Not your booking' }
    }

    const dispute = booking.dispute
    if (!dispute) {
      return { booking: null, dispute: null, error: 'No dispute on this booking' }
    }

    if (dispute.status !== 'OPEN') {
      return { booking: null, dispute: null, error: `Dispute is already ${dispute.status.toLowerCase()}` }
    }

    if (dispute.vendorResponse) {
      return { booking: null, dispute: null, error: 'You have already responded to this dispute' }
    }

    // Response window: once within DISPUTE_RESPONSE_HOURS of the dispute being opened
    const responseWindowMs = getDisputeResponseHours() * 60 * 60 * 1000
    if (!dispute.createdAt || Date.now() - new Date(dispute.createdAt).getTime() > responseWindowMs) {
      return {
        booking: null,
        dispute: null,
        error: `Dispute response window of ${getDisputeResponseHours()} hours has expired`,
      }
    }

    const updatedDispute = await getPrisma().bookingDispute.update({
      where: { id: dispute.id },
      data: {
        vendorResponse: response ?? null,
        status: 'UNDER_REVIEW',
      },
      include: {
        booking: {
          select: {
            id: true,
            serviceId: true,
            slotId: true,
            customerId: true,
            vendorId: true,
            status: true,
            source: true,
            checkedInAt: true,
            completedAt: true,
            noShowAt: true,
            slot: { select: { id: true, startAt: true, service: { select: { title: true } } } },
          },
        },
      },
    })

    if (evidenceUrls && evidenceUrls.length > 0) {
      await getPrisma().bookingDisputeEvidence.createMany({
        data: evidenceUrls.map((url) => ({
          disputeId: dispute.id,
          uploadedById: userId,
          url,
        })),
      })
    }

    await getPrisma().bookingStatusHistory.create({
      data: {
        bookingId,
        status: booking.status as any,
        changedBy: userId,
        actorType: 'VENDOR',
        notes: `Dispute responded: ${response}`,
        metadata: { response, disputeId: dispute.id } as Prisma.InputJsonValue,
      },
    })

    // Notify the customer and admins
    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.DISPUTE_RESOLVED,
        'Vendor Responded',
        `The vendor has responded to the dispute for booking "${booking.slot?.service?.title || 'service'}".`
      )
    }

    const admins = await getPrisma().user.findMany({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    for (const admin of admins) {
      await createNotification(
        admin.id,
        NotificationType.DISPUTE_RESOLVED,
        'Vendor Responded to Dispute',
        `A vendor has responded to dispute ${dispute.id} for booking "${booking.slot?.service?.title || 'service'}".`
      )
    }

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Dispute responded', { bookingId, userId, disputeId: dispute.id })
    return { booking: updatedDispute.booking, dispute: updatedDispute }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error responding to dispute', error)
    return { booking: null, dispute: null, error: 'Failed to respond to dispute' }
  }
}

export async function refundBooking(
  bookingId: string,
  adminId: string,
  reason: string,
  perf?: PerformanceLogger
): Promise<{ booking: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      include: {
        slot: { select: { id: true, startAt: true, service: { select: { title: true } } } },
        payments: { select: { id: true, status: true, amount: true, reference: true, paystackRef: true, refundedAmount: true, unapplied: true } },
      },
    })

    if (!booking) {
      return { booking: null, error: 'Booking not found' }
    }

    if (!['COMPLETED', 'CANCELLED', 'NO_SHOW', 'DISPUTED'].includes(booking.status)) {
      return { booking: null, error: `Cannot refund booking with status ${booking.status}` }
    }

    const paidPayments = booking.payments?.filter((p) => p.status === 'PAID') || []
    if (paidPayments.length === 0) {
      return { booking: null, error: 'No paid payments to refund' }
    }

    // Record the amount due in the refund claim intent. Refunds are manual at
    // launch: no Paystack call, no transition to REFUNDED here. The admin marks
    // the refund separately via the mark-refunded endpoint.
    const payable = paidNotRefunded(booking.payments as any)
    const amountDueGhs = Number(payable.toNumber())

    const claimToken = `refund-${bookingId}-${randomUUID()}`
    const intent = {
      outcome: 'REFUND',
      amountDueGhs,
      reason,
      claimToken,
      claimedAt: new Date().toISOString(),
    }

    const claim = await claimRefundBooking(bookingId, intent)
    if (!claim.claimed) {
      return { booking: null, error: 'Refund is already being processed for this booking' }
    }

    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.BOOKING_CANCELLED,
        'Refund Will Be Processed',
        `A refund of GHS ${amountDueGhs.toFixed(2)} has been recorded for your booking "${booking.slot?.service?.title || 'service'}". Reason: ${reason}. It will be processed by an admin.`
      )
    }

    await createNotification(
      booking.vendorId,
      NotificationType.BOOKING_CANCELLED,
      'Refund Will Be Processed',
      `A refund of GHS ${amountDueGhs.toFixed(2)} has been recorded for booking "${booking.slot?.service?.title || 'service'}". Reason: ${reason}.`
    )

    await createNotification(
      'system',
      NotificationType.SYSTEM_ALERT,
      'Refund Due',
      `Booking ${booking.id}: GHS ${amountDueGhs.toFixed(2)} admin refund due (${reason}).`
    )

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking refund recorded (manual at launch)', { bookingId, adminId, reason, amountDueGhs })
    return { booking }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error refunding booking', error)
    return { booking: null, error: 'Failed to refund booking' }
  }
}

export async function declineBooking(
  bookingId: string,
  vendorId: string,
  reason: string,
  perf?: PerformanceLogger
): Promise<{ booking: any; error?: string }> {
  const prismaPerfStart = perf ? perf.markPrismaStart() : 0

  try {
    const booking = await getPrisma().booking.findUnique({
      where: { id: bookingId },
      include: {
        slot: { select: { id: true, startAt: true, service: { select: { title: true } } } },
        payments: { select: { id: true, status: true, amount: true, reference: true, paystackRef: true, type: true, unapplied: true } },
        service: { select: { bookingMode: true } },
        customer: { select: { id: true, email: true } },
        vendor: { select: { id: true, email: true } },
      },
    })

    if (!booking) {
      return { booking: null, error: 'Booking not found' }
    }

    if (booking.vendorId !== vendorId) {
      return { booking: null, error: 'Forbidden: Only the vendor can decline this booking' }
    }

    if (booking.service?.bookingMode !== 'REQUEST') {
      return { booking: null, error: 'Can only decline REQUEST mode bookings' }
    }

    if (booking.status !== 'PENDING') {
      return { booking: null, error: `Cannot decline booking with status ${booking.status}` }
    }

    const paidPayments = booking.payments?.filter((p) => p.status === 'PAID' && p.type === 'DEPOSIT') || []
    if (paidPayments.length === 0) {
      return { booking: null, error: 'No paid deposit to refund' }
    }

    // Record the amount due in the refund claim intent. Refunds are manual at
    // launch: no Paystack call. Booking is set to CANCELLED and the slot is
    // released so nobody can accept it later. Admins mark the refund separately.
    const payable = paidNotRefunded(booking.payments as any)
    const amountDueGhs = Number(payable.toNumber())

    const claimToken = `refund-${bookingId}-${randomUUID()}`
    const intent = {
      outcome: 'DECLINE',
      amountDueGhs,
      reason,
      claimToken,
      claimedAt: new Date().toISOString(),
    }
    const claim = await claimRefundBooking(bookingId, intent)
    if (!claim.claimed) {
      return { booking: null, error: 'Refund is already being processed for this booking' }
    }

    const txResult = await getPrisma().$transaction(async (tx) => {
      await tx.bookingSlot.update({
        where: { id: booking.slotId },
        data: {
          bookedCount: { decrement: booking.quantity },
          status: 'AVAILABLE',
        },
      })

      const updated = await tx.booking.update({
        where: { id: bookingId },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          refundedAt: null,
          cancellationReason: `Declined by vendor: ${reason}`,
        },
        include: {
          slot: { select: { id: true, startAt: true, endAt: true } },
          service: { select: { id: true, title: true } },
          customer: { select: { id: true, email: true } },
          vendor: { select: { id: true, email: true } },
        },
      })

      await writeStatusHistory(
        tx,
        bookingId,
        booking.status,
        'CANCELLED',
        vendorId,
        'VENDOR',
        `Declined by vendor: ${reason}`,
        { reason }
      )

      return updated
    })

    if (booking.customerId) {
      await createNotification(
        booking.customerId,
        NotificationType.BOOKING_CANCELLED,
        'Booking Declined',
        `Your booking request for "${booking.slot?.service?.title || 'service'}" was declined by the vendor. A refund of GHS ${amountDueGhs.toFixed(2)} is due and will be processed. Reason: ${reason}`
      )
    }

    await createNotification(
      booking.vendorId,
      NotificationType.BOOKING_CANCELLED,
      'Booking Declined',
      `You declined the booking request for "${booking.slot?.service?.title || 'service'}". A refund of GHS ${amountDueGhs.toFixed(2)} is due and will be processed.`
    )

    await createNotification(
      'system',
      NotificationType.SYSTEM_ALERT,
      'Refund Due',
      `Booking ${booking.id}: GHS ${amountDueGhs.toFixed(2)} refund due for decline (${reason}).`
    )

    perf?.markPrismaEnd(prismaPerfStart)
    logInfo('Booking declined by vendor', { bookingId, vendorId, reason, amountDueGhs })
    return { booking: txResult }
  } catch (error) {
    perf?.markPrismaEnd(prismaPerfStart)
    logError('Error declining booking', error)
    return { booking: null, error: 'Failed to decline booking' }
  }
}