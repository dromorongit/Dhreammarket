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