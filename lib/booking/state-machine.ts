import { BookingStatus, ActorType } from '@prisma/client'
import { getDisputeWindowHours } from '@/lib/feature-flags'

export type BookingStatusType = BookingStatus
export type ActorTypeValue = ActorType

export interface TransitionRule {
  from: BookingStatusType
  to: BookingStatusType
  actors: ActorTypeValue[]
  guard?: (ctx: TransitionContext) => boolean
}

export interface TransitionContext {
  booking: {
    id: string
    status: BookingStatusType
    slotId: string
    customerId: string | null
    vendorId: string
    startAt: Date
    source: string
    checkedInAt: Date | null
    completedAt?: Date | null
    noShowAt?: Date | null
    payments?: Array<{ status: string }>
    slot?: { startAt: Date; service?: { title: string } }
  }
  actorId: string
  actorRole: ActorTypeValue
  metadata?: Record<string, unknown>
}

export const TRANSITION_RULES: TransitionRule[] = [
  {
    from: 'PENDING',
    to: 'CONFIRMED',
    actors: ['ADMIN', 'SYSTEM'],
    guard: (ctx) => ctx.booking.payments?.[0]?.status === 'PAID',
  },
  {
    from: 'PENDING',
    to: 'CANCELLED',
    actors: ['CUSTOMER', 'VENDOR', 'ADMIN'],
    guard: (ctx) => (ctx.booking.slot?.startAt ?? new Date()) > new Date(),
  },
  {
    from: 'CONFIRMED',
    to: 'CANCELLED',
    actors: ['CUSTOMER', 'VENDOR', 'ADMIN'],
    guard: (ctx) => (ctx.booking.slot?.startAt ?? new Date()) > new Date(),
  },
  {
    from: 'CONFIRMED',
    to: 'COMPLETED',
    actors: ['VENDOR', 'ADMIN'],
    guard: (ctx) => ctx.booking.source !== 'ONLINE' || !!ctx.booking.checkedInAt,
  },
  {
    from: 'CONFIRMED',
    to: 'NO_SHOW',
    actors: ['VENDOR', 'ADMIN'],
    guard: (ctx) => (ctx.booking.slot?.startAt ?? new Date()) < new Date(),
  },
  {
    from: 'CONFIRMED',
    to: 'RESCHEDULED',
    actors: ['CUSTOMER', 'VENDOR', 'ADMIN'],
    guard: (ctx) => (ctx.booking.slot?.startAt ?? new Date()) > new Date(),
  },
  {
    from: 'COMPLETED',
    to: 'DISPUTED',
    actors: ['CUSTOMER'],
    guard: (ctx) => {
      const completedAt = ctx.booking.completedAt
      if (!completedAt) return false
      const windowMs = getDisputeWindowHours() * 60 * 60 * 1000
      return Date.now() - new Date(completedAt).getTime() <= windowMs
    },
  },
  {
    from: 'NO_SHOW',
    to: 'DISPUTED',
    actors: ['CUSTOMER'],
    guard: (ctx) => {
      const noShowAt = ctx.booking.noShowAt
      if (!noShowAt) return false
      const windowMs = getDisputeWindowHours() * 60 * 60 * 1000
      return Date.now() - new Date(noShowAt).getTime() <= windowMs
    },
  },
  {
    from: 'RESCHEDULED',
    to: 'CONFIRMED',
    actors: ['CUSTOMER', 'VENDOR', 'ADMIN', 'SYSTEM'],
  },
  {
    from: 'RESCHEDULED',
    to: 'CANCELLED',
    actors: ['CUSTOMER', 'VENDOR', 'ADMIN'],
    guard: (ctx) => (ctx.booking.slot?.startAt ?? new Date()) > new Date(),
  },
  {
    from: 'RESCHEDULED',
    to: 'COMPLETED',
    actors: ['VENDOR', 'ADMIN'],
    guard: (ctx) => ctx.booking.source !== 'ONLINE' || !!ctx.booking.checkedInAt,
  },
  {
    from: 'RESCHEDULED',
    to: 'NO_SHOW',
    actors: ['VENDOR', 'ADMIN'],
    guard: (ctx) => (ctx.booking.slot?.startAt ?? new Date()) < new Date(),
  },
  {
    from: 'DISPUTED',
    to: 'CANCELLED',
    actors: ['ADMIN'],
    guard: (ctx) => (ctx.booking.slot?.startAt ?? new Date()) > new Date(),
  },
  {
    from: 'COMPLETED',
    to: 'REFUNDED',
    actors: ['ADMIN'],
  },
  {
    from: 'CANCELLED',
    to: 'REFUNDED',
    actors: ['ADMIN'],
  },
  {
    from: 'NO_SHOW',
    to: 'REFUNDED',
    actors: ['ADMIN'],
  },
  {
    from: 'DISPUTED',
    to: 'REFUNDED',
    actors: ['ADMIN'],
  },
  {
    from: 'DISPUTED',
    to: 'COMPLETED',
    actors: ['ADMIN'],
  },
]

export function findTransitionRule(
  from: BookingStatusType,
  to: BookingStatusType,
  actor: ActorTypeValue
): TransitionRule | undefined {
  return TRANSITION_RULES.find(
    (rule) => rule.from === from && rule.to === to && rule.actors.includes(actor)
  )
}

export function getAllowedTransitions(
  from: BookingStatusType,
  actor: ActorTypeValue
): BookingStatusType[] {
  return TRANSITION_RULES.filter(
    (rule) => rule.from === from && rule.actors.includes(actor)
  ).map((rule) => rule.to)
}

/**
 * Action names the current actor is allowed to take on a booking, computed
 * from the state machine transition rules (guards included). `check-in` is
 * handled separately because it does not change the booking status.
 *
 * Vendors may only confirm or decline a REQUEST-mode booking that has a PAID
 * deposit. Disputes can only be opened by the customer, so they never appear
 * for a vendor actor.
 */
export function getAllowedActions(
  booking: {
    status: BookingStatusType
    source: string
    bookingMode?: string
    startAt: Date
    checkedInAt: Date | null
    completedAt?: Date | null
    noShowAt?: Date | null
    payments?: Array<{ status: string; type?: string }>
    slot?: { startAt: Date }
  },
  actor: ActorTypeValue
): string[] {
  const actions: string[] = []
  const now = new Date()
  const from = booking.status as BookingStatusType

  const context: TransitionContext = {
    booking: {
      id: '',
      status: from,
      slotId: '',
      customerId: '',
      vendorId: '',
      startAt: booking.startAt,
      source: booking.source,
      checkedInAt: booking.checkedInAt,
      completedAt: booking.completedAt ?? null,
      noShowAt: booking.noShowAt ?? null,
      payments: booking.payments,
      slot: booking.slot ? { startAt: booking.slot.startAt } : undefined,
    },
    actorId: '',
    actorRole: actor,
  }

  const actionMap: Array<[string, BookingStatusType]> = [
    ['confirm', 'CONFIRMED'],
    ['cancel', 'CANCELLED'],
    ['complete', 'COMPLETED'],
    ['no-show', 'NO_SHOW'],
    ['reschedule', 'RESCHEDULED'],
    ['dispute', 'DISPUTED'],
    ['decline', 'REFUNDED'],
  ]

  for (const [action, to] of actionMap) {
    if (validateTransition(from, to, actor, context).valid) {
      actions.push(action)
    }
  }

  // check-in is not a status transition.
  if (
    (from === 'CONFIRMED' || from === 'RESCHEDULED') &&
    (actor === 'VENDOR' || actor === 'ADMIN') &&
    booking.startAt <= now &&
    !booking.checkedInAt
  ) {
    actions.push('check-in')
  }

  // Vendor-only: confirm or decline a REQUEST booking with a PAID deposit.
  const paidDeposit = booking.payments?.some((p) => p.status === 'PAID' && p.type === 'DEPOSIT')
  if (actor === 'VENDOR' && from === 'PENDING' && booking.bookingMode === 'REQUEST' && paidDeposit) {
    if (!actions.includes('confirm')) actions.push('confirm')
    if (!actions.includes('decline')) actions.push('decline')
  }

  return actions
}

export function validateTransition(
  from: BookingStatusType,
  to: BookingStatusType,
  actor: ActorTypeValue,
  context: TransitionContext
): { valid: boolean; error?: string } {
  const rule = findTransitionRule(from, to, actor)

  if (!rule) {
    return { valid: false, error: `Transition from ${from} to ${to} not allowed for ${actor}` }
  }

  if (rule.guard && !rule.guard(context)) {
    return { valid: false, error: `Guard condition failed for ${from} -> ${to}` }
  }

  return { valid: true }
}

export function getActorFromRole(role: string): ActorTypeValue {
  switch (role) {
    case 'CUSTOMER':
      return 'CUSTOMER'
    case 'VENDOR':
      return 'VENDOR'
    case 'ADMIN':
    case 'SUPER_ADMIN':
      return 'ADMIN'
    default:
      return 'SYSTEM'
  }
}

export const VALID_STATUSES: BookingStatusType[] = [
  'PENDING',
  'CONFIRMED',
  'RESCHEDULED',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
  'DISPUTED',
  'REFUNDED',
]