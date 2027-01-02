import { describe, it, expect } from 'vitest'
import {
  TRANSITION_RULES,
  validateTransition,
  getAllowedTransitions,
  findTransitionRule,
  getActorFromRole,
  VALID_STATUSES,
} from './state-machine'
import { BookingStatus, ActorType } from '@prisma/client'

type BookingStatusType = BookingStatus
type ActorTypeValue = ActorType

function createContext(
  from: BookingStatusType,
  actorId: string,
  actorRole: ActorTypeValue,
  overrides: Partial<{
    slotStartAt: Date
    paymentStatus: string
    completedAt: Date
    noShowAt: Date
    source: string
    checkedInAt: Date | null
  }> = {}
) {
  const now = new Date()
  return {
    booking: {
      id: 'booking_1',
      status: from,
      slotId: 'slot_1',
      customerId: 'customer_1',
      vendorId: 'vendor_1',
      startAt: now,
      source: overrides.source ?? 'OFFLINE',
      completedAt: overrides.completedAt ?? null,
      noShowAt: overrides.noShowAt ?? null,
      checkedInAt: overrides.checkedInAt ?? null,
      payments: overrides.paymentStatus ? [{ status: overrides.paymentStatus }] : [],
      slot: {
        startAt: overrides.slotStartAt ?? new Date(now.getTime() + 24 * 60 * 60 * 1000),
      },
    },
    actorId,
    actorRole,
    metadata: {},
  }
}

describe('State Machine - Transition Rules', () => {
  describe('getActorFromRole', () => {
    it('maps CUSTOMER to CUSTOMER', () => {
      expect(getActorFromRole('CUSTOMER')).toBe('CUSTOMER')
    })
    it('maps VENDOR to VENDOR', () => {
      expect(getActorFromRole('VENDOR')).toBe('VENDOR')
    })
    it('maps ADMIN to ADMIN', () => {
      expect(getActorFromRole('ADMIN')).toBe('ADMIN')
    })
    it('maps SUPER_ADMIN to ADMIN', () => {
      expect(getActorFromRole('SUPER_ADMIN')).toBe('ADMIN')
    })
    it('maps unknown to SYSTEM', () => {
      expect(getActorFromRole('UNKNOWN')).toBe('SYSTEM')
    })
  })

  describe('VALID_STATUSES', () => {
    it('includes all expected statuses', () => {
      expect(VALID_STATUSES).toEqual([
        'PENDING',
        'CONFIRMED',
        'RESCHEDULED',
        'COMPLETED',
        'CANCELLED',
        'NO_SHOW',
        'DISPUTED',
        'REFUNDED',
      ])
    })
  })

  describe('TRANSITION_RULES table', () => {
    const expectedTransitions: Array<{
      from: BookingStatusType
      to: BookingStatusType
      actors: ActorTypeValue[]
      hasGuard: boolean
    }> = [
      { from: 'PENDING', to: 'CONFIRMED', actors: ['ADMIN', 'SYSTEM'], hasGuard: true },
      { from: 'PENDING', to: 'CANCELLED', actors: ['CUSTOMER', 'VENDOR', 'ADMIN'], hasGuard: true },
      { from: 'CONFIRMED', to: 'CANCELLED', actors: ['CUSTOMER', 'VENDOR', 'ADMIN'], hasGuard: true },
      { from: 'CONFIRMED', to: 'COMPLETED', actors: ['VENDOR', 'ADMIN'], hasGuard: true },
      { from: 'CONFIRMED', to: 'NO_SHOW', actors: ['VENDOR', 'ADMIN'], hasGuard: true },
      { from: 'CONFIRMED', to: 'RESCHEDULED', actors: ['CUSTOMER', 'VENDOR', 'ADMIN'], hasGuard: true },
      { from: 'COMPLETED', to: 'DISPUTED', actors: ['CUSTOMER'], hasGuard: true },
      { from: 'NO_SHOW', to: 'DISPUTED', actors: ['CUSTOMER'], hasGuard: true },
      { from: 'RESCHEDULED', to: 'CONFIRMED', actors: ['CUSTOMER', 'VENDOR', 'ADMIN', 'SYSTEM'], hasGuard: false },
      { from: 'RESCHEDULED', to: 'CANCELLED', actors: ['CUSTOMER', 'VENDOR', 'ADMIN'], hasGuard: true },
      { from: 'RESCHEDULED', to: 'COMPLETED', actors: ['VENDOR', 'ADMIN'], hasGuard: true },
      { from: 'RESCHEDULED', to: 'NO_SHOW', actors: ['VENDOR', 'ADMIN'], hasGuard: true },
      { from: 'DISPUTED', to: 'CANCELLED', actors: ['ADMIN'], hasGuard: true },
      { from: 'COMPLETED', to: 'REFUNDED', actors: ['ADMIN'], hasGuard: false },
      { from: 'CANCELLED', to: 'REFUNDED', actors: ['ADMIN'], hasGuard: false },
      { from: 'NO_SHOW', to: 'REFUNDED', actors: ['ADMIN'], hasGuard: false },
      { from: 'DISPUTED', to: 'REFUNDED', actors: ['ADMIN'], hasGuard: false },
      { from: 'DISPUTED', to: 'COMPLETED', actors: ['ADMIN'], hasGuard: false },
    ]

    it('has all expected transitions defined', () => {
      expect(TRANSITION_RULES.length).toBe(expectedTransitions.length)

      for (const expected of expectedTransitions) {
        const rule = TRANSITION_RULES.find(
          (r) => r.from === expected.from && r.to === expected.to
        )
        expect(rule).toBeDefined()
        if (rule) {
          expect(rule.actors.sort()).toEqual(expected.actors.sort())
          expect(!!rule.guard).toBe(expected.hasGuard)
        }
      }
    })

    it('has no duplicate from/to/actor combinations', () => {
      const seen = new Set<string>()
      for (const rule of TRANSITION_RULES) {
        for (const actor of rule.actors) {
          const key = `${rule.from}->${rule.to}:${actor}`
          expect(seen.has(key)).toBe(false)
          seen.add(key)
        }
      }
    })
  })

  describe('validateTransition - table driven', () => {
    const testCases: Array<{
      name: string
      from: BookingStatusType
      to: BookingStatusType
      actorRole: ActorTypeValue
      contextOverrides: Partial<{ slotStartAt: Date; paymentStatus: string }>
      expectedValid: boolean
      expectedErrorContains?: string
    }> = [
      // PENDING -> CONFIRMED
      { name: 'PENDING->CONFIRMED by ADMIN with PAID payment', from: 'PENDING', to: 'CONFIRMED', actorRole: 'ADMIN', contextOverrides: { paymentStatus: 'PAID' }, expectedValid: true },
      { name: 'PENDING->CONFIRMED by SYSTEM with PAID payment', from: 'PENDING', to: 'CONFIRMED', actorRole: 'SYSTEM', contextOverrides: { paymentStatus: 'PAID' }, expectedValid: true },
      { name: 'PENDING->CONFIRMED by ADMIN with PENDING payment', from: 'PENDING', to: 'CONFIRMED', actorRole: 'ADMIN', contextOverrides: { paymentStatus: 'PENDING' }, expectedValid: false, expectedErrorContains: 'Guard condition failed' },
      { name: 'PENDING->CONFIRMED by CUSTOMER', from: 'PENDING', to: 'CONFIRMED', actorRole: 'CUSTOMER', contextOverrides: { paymentStatus: 'PAID' }, expectedValid: false, expectedErrorContains: 'not allowed' },
      { name: 'PENDING->CONFIRMED by VENDOR', from: 'PENDING', to: 'CONFIRMED', actorRole: 'VENDOR', contextOverrides: { paymentStatus: 'PAID' }, expectedValid: false, expectedErrorContains: 'not allowed' },

      // PENDING -> CANCELLED
      { name: 'PENDING->CANCELLED by CUSTOMER (future slot)', from: 'PENDING', to: 'CANCELLED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: true },
      { name: 'PENDING->CANCELLED by VENDOR (future slot)', from: 'PENDING', to: 'CANCELLED', actorRole: 'VENDOR', contextOverrides: {}, expectedValid: true },
      { name: 'PENDING->CANCELLED by ADMIN (future slot)', from: 'PENDING', to: 'CANCELLED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'PENDING->CANCELLED by CUSTOMER (past slot)', from: 'PENDING', to: 'CANCELLED', actorRole: 'CUSTOMER', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: false, expectedErrorContains: 'Guard condition failed' },
      { name: 'PENDING->CANCELLED by SYSTEM', from: 'PENDING', to: 'CANCELLED', actorRole: 'SYSTEM', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },

      // CONFIRMED -> CANCELLED
      { name: 'CONFIRMED->CANCELLED by CUSTOMER (future slot)', from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: true },
      { name: 'CONFIRMED->CANCELLED by VENDOR (future slot)', from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'VENDOR', contextOverrides: {}, expectedValid: true },
      { name: 'CONFIRMED->CANCELLED by ADMIN (future slot)', from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'CONFIRMED->CANCELLED by CUSTOMER (past slot)', from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'CUSTOMER', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: false, expectedErrorContains: 'Guard condition failed' },
      { name: 'CONFIRMED->CANCELLED by SYSTEM', from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'SYSTEM', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },

      // CONFIRMED -> COMPLETED
      { name: 'CONFIRMED->COMPLETED by VENDOR', from: 'CONFIRMED', to: 'COMPLETED', actorRole: 'VENDOR', contextOverrides: {}, expectedValid: true },
      { name: 'CONFIRMED->COMPLETED by ADMIN', from: 'CONFIRMED', to: 'COMPLETED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'CONFIRMED->COMPLETED by CUSTOMER', from: 'CONFIRMED', to: 'COMPLETED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },

      // CONFIRMED -> NO_SHOW
      { name: 'CONFIRMED->NO_SHOW by VENDOR (past slot)', from: 'CONFIRMED', to: 'NO_SHOW', actorRole: 'VENDOR', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: true },
      { name: 'CONFIRMED->NO_SHOW by ADMIN (past slot)', from: 'CONFIRMED', to: 'NO_SHOW', actorRole: 'ADMIN', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: true },
      { name: 'CONFIRMED->NO_SHOW by VENDOR (future slot)', from: 'CONFIRMED', to: 'NO_SHOW', actorRole: 'VENDOR', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'Guard condition failed' },
      { name: 'CONFIRMED->NO_SHOW by CUSTOMER', from: 'CONFIRMED', to: 'NO_SHOW', actorRole: 'CUSTOMER', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: false, expectedErrorContains: 'not allowed' },

      // CONFIRMED -> RESCHEDULED
      { name: 'CONFIRMED->RESCHEDULED by CUSTOMER (future slot)', from: 'CONFIRMED', to: 'RESCHEDULED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: true },
      { name: 'CONFIRMED->RESCHEDULED by VENDOR (future slot)', from: 'CONFIRMED', to: 'RESCHEDULED', actorRole: 'VENDOR', contextOverrides: {}, expectedValid: true },
      { name: 'CONFIRMED->RESCHEDULED by ADMIN (future slot)', from: 'CONFIRMED', to: 'RESCHEDULED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'CONFIRMED->RESCHEDULED by CUSTOMER (past slot)', from: 'CONFIRMED', to: 'RESCHEDULED', actorRole: 'CUSTOMER', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: false, expectedErrorContains: 'Guard condition failed' },

      // COMPLETED -> DISPUTED (customer only, within dispute window)
      { name: 'COMPLETED->DISPUTED by CUSTOMER within window', from: 'COMPLETED', to: 'DISPUTED', actorRole: 'CUSTOMER', contextOverrides: { completedAt: new Date() }, expectedValid: true },
      { name: 'COMPLETED->DISPUTED by CUSTOMER outside window', from: 'COMPLETED', to: 'DISPUTED', actorRole: 'CUSTOMER', contextOverrides: { completedAt: new Date(Date.now() - 49 * 60 * 60 * 1000) }, expectedValid: false, expectedErrorContains: 'Guard condition failed' },
      { name: 'COMPLETED->DISPUTED by VENDOR', from: 'COMPLETED', to: 'DISPUTED', actorRole: 'VENDOR', contextOverrides: { completedAt: new Date() }, expectedValid: false, expectedErrorContains: 'not allowed' },

      // RESCHEDULED -> CONFIRMED
      { name: 'RESCHEDULED->CONFIRMED by CUSTOMER', from: 'RESCHEDULED', to: 'CONFIRMED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: true },
      { name: 'RESCHEDULED->CONFIRMED by VENDOR', from: 'RESCHEDULED', to: 'CONFIRMED', actorRole: 'VENDOR', contextOverrides: {}, expectedValid: true },
      { name: 'RESCHEDULED->CONFIRMED by ADMIN', from: 'RESCHEDULED', to: 'CONFIRMED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'RESCHEDULED->CONFIRMED by SYSTEM', from: 'RESCHEDULED', to: 'CONFIRMED', actorRole: 'SYSTEM', contextOverrides: {}, expectedValid: true },

      // RESCHEDULED -> CANCELLED
      { name: 'RESCHEDULED->CANCELLED by CUSTOMER (future slot)', from: 'RESCHEDULED', to: 'CANCELLED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: true },
      { name: 'RESCHEDULED->CANCELLED by VENDOR (future slot)', from: 'RESCHEDULED', to: 'CANCELLED', actorRole: 'VENDOR', contextOverrides: {}, expectedValid: true },
      { name: 'RESCHEDULED->CANCELLED by ADMIN (future slot)', from: 'RESCHEDULED', to: 'CANCELLED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'RESCHEDULED->CANCELLED by CUSTOMER (past slot)', from: 'RESCHEDULED', to: 'CANCELLED', actorRole: 'CUSTOMER', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: false, expectedErrorContains: 'Guard condition failed' },

      // RESCHEDULED -> COMPLETED
      { name: 'RESCHEDULED->COMPLETED by VENDOR (OFFLINE, no check-in)', from: 'RESCHEDULED', to: 'COMPLETED', actorRole: 'VENDOR', contextOverrides: { source: 'OFFLINE' }, expectedValid: true },
      { name: 'RESCHEDULED->COMPLETED by ADMIN (OFFLINE, no check-in)', from: 'RESCHEDULED', to: 'COMPLETED', actorRole: 'ADMIN', contextOverrides: { source: 'OFFLINE' }, expectedValid: true },
      { name: 'RESCHEDULED->COMPLETED by VENDOR (ONLINE, no check-in)', from: 'RESCHEDULED', to: 'COMPLETED', actorRole: 'VENDOR', contextOverrides: { source: 'ONLINE' }, expectedValid: false, expectedErrorContains: 'Guard condition failed' },
      { name: 'RESCHEDULED->COMPLETED by VENDOR (ONLINE, checked-in)', from: 'RESCHEDULED', to: 'COMPLETED', actorRole: 'VENDOR', contextOverrides: { source: 'ONLINE', checkedInAt: new Date() }, expectedValid: true },
      { name: 'RESCHEDULED->COMPLETED by CUSTOMER', from: 'RESCHEDULED', to: 'COMPLETED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },

      // RESCHEDULED -> NO_SHOW
      { name: 'RESCHEDULED->NO_SHOW by VENDOR (past slot)', from: 'RESCHEDULED', to: 'NO_SHOW', actorRole: 'VENDOR', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: true },
      { name: 'RESCHEDULED->NO_SHOW by ADMIN (past slot)', from: 'RESCHEDULED', to: 'NO_SHOW', actorRole: 'ADMIN', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: true },
      { name: 'RESCHEDULED->NO_SHOW by VENDOR (future slot)', from: 'RESCHEDULED', to: 'NO_SHOW', actorRole: 'VENDOR', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'Guard condition failed' },

      // NO_SHOW -> DISPUTED (customer only, within dispute window)
      { name: 'NO_SHOW->DISPUTED by CUSTOMER within window', from: 'NO_SHOW', to: 'DISPUTED', actorRole: 'CUSTOMER', contextOverrides: { noShowAt: new Date() }, expectedValid: true },
      { name: 'NO_SHOW->DISPUTED by CUSTOMER outside window', from: 'NO_SHOW', to: 'DISPUTED', actorRole: 'CUSTOMER', contextOverrides: { noShowAt: new Date(Date.now() - 49 * 60 * 60 * 1000) }, expectedValid: false, expectedErrorContains: 'Guard condition failed' },

      // DISPUTED -> COMPLETED (admin resolves in vendor favor)
      { name: 'DISPUTED->COMPLETED by ADMIN', from: 'DISPUTED', to: 'COMPLETED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'DISPUTED->COMPLETED by CUSTOMER', from: 'DISPUTED', to: 'COMPLETED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },
      { name: 'DISPUTED->COMPLETED by VENDOR', from: 'DISPUTED', to: 'COMPLETED', actorRole: 'VENDOR', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },

      // DISPUTED -> CANCELLED
      { name: 'DISPUTED->CANCELLED by ADMIN (future slot)', from: 'DISPUTED', to: 'CANCELLED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'DISPUTED->CANCELLED by ADMIN (past slot)', from: 'DISPUTED', to: 'CANCELLED', actorRole: 'ADMIN', contextOverrides: { slotStartAt: new Date('2020-01-01') }, expectedValid: false, expectedErrorContains: 'Guard condition failed' },
      { name: 'DISPUTED->CANCELLED by CUSTOMER', from: 'DISPUTED', to: 'CANCELLED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },

      // * -> REFUNDED
      { name: 'COMPLETED->REFUNDED by ADMIN', from: 'COMPLETED', to: 'REFUNDED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'CANCELLED->REFUNDED by ADMIN', from: 'CANCELLED', to: 'REFUNDED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'NO_SHOW->REFUNDED by ADMIN', from: 'NO_SHOW', to: 'REFUNDED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'DISPUTED->REFUNDED by ADMIN', from: 'DISPUTED', to: 'REFUNDED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: true },
      { name: 'PENDING->REFUNDED by ADMIN', from: 'PENDING', to: 'REFUNDED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },
      { name: 'CONFIRMED->REFUNDED by ADMIN', from: 'CONFIRMED', to: 'REFUNDED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },
      { name: 'RESCHEDULED->REFUNDED by ADMIN', from: 'RESCHEDULED', to: 'REFUNDED', actorRole: 'ADMIN', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },
      { name: 'COMPLETED->REFUNDED by CUSTOMER', from: 'COMPLETED', to: 'REFUNDED', actorRole: 'CUSTOMER', contextOverrides: {}, expectedValid: false, expectedErrorContains: 'not allowed' },
    ]

    for (const tc of testCases) {
      it(tc.name, () => {
        const context = createContext(tc.from, 'user_1', tc.actorRole, tc.contextOverrides)
        const result = validateTransition(tc.from, tc.to, tc.actorRole, context)
        expect(result.valid).toBe(tc.expectedValid)
        if (!tc.expectedValid && tc.expectedErrorContains) {
          expect(result.error).toContain(tc.expectedErrorContains)
        }
      })
    }
  })

  describe('getAllowedTransitions', () => {
    it('returns allowed transitions for CUSTOMER from PENDING', () => {
      const transitions = getAllowedTransitions('PENDING', 'CUSTOMER')
      expect(transitions).toEqual(['CANCELLED'])
    })

    it('returns allowed transitions for VENDOR from CONFIRMED', () => {
      const transitions = getAllowedTransitions('CONFIRMED', 'VENDOR')
      expect(transitions.sort()).toEqual(['CANCELLED', 'COMPLETED', 'NO_SHOW', 'RESCHEDULED'].sort())
    })

    it('returns allowed transitions for ADMIN from DISPUTED', () => {
      const transitions = getAllowedTransitions('DISPUTED', 'ADMIN')
      expect(transitions.sort()).toEqual(['CANCELLED', 'COMPLETED', 'REFUNDED'].sort())
    })

    it('returns empty array for invalid from status', () => {
      const transitions = getAllowedTransitions('INVALID' as any, 'ADMIN')
      expect(transitions).toEqual([])
    })
  })

  describe('findTransitionRule', () => {
    it('finds rule for valid transition', () => {
      const rule = findTransitionRule('PENDING', 'CONFIRMED', 'ADMIN')
      expect(rule).toBeDefined()
      expect(rule?.from).toBe('PENDING')
      expect(rule?.to).toBe('CONFIRMED')
      expect(rule?.actors).toContain('ADMIN')
    })

    it('returns undefined for invalid transition', () => {
      const rule = findTransitionRule('PENDING', 'COMPLETED', 'ADMIN')
      expect(rule).toBeUndefined()
    })

    it('returns undefined for unauthorized actor', () => {
      const rule = findTransitionRule('PENDING', 'CONFIRMED', 'CUSTOMER')
      expect(rule).toBeUndefined()
    })
  })
})