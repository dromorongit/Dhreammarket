import { describe, it, expect } from 'vitest'
import { isGuestTicket } from './guest-ticket'

describe('lib/support-core/guest-ticket', () => {
  it('returns true for guest ticket (userId null, guestToken non-empty string)', () => {
    expect(isGuestTicket({ userId: null, guestToken: 'guest-token-abc' })).toBe(true)
  })

  it('returns false for customer ticket (userId present)', () => {
    expect(isGuestTicket({ userId: 'user-123', guestToken: null })).toBe(false)
    expect(isGuestTicket({ userId: 'user-123', guestToken: 'some-token' })).toBe(false)
  })

  it('returns false when guestToken is empty string', () => {
    expect(isGuestTicket({ userId: null, guestToken: '' })).toBe(false)
  })

  it('returns false when guestToken is null', () => {
    expect(isGuestTicket({ userId: null, guestToken: null })).toBe(false)
  })

  it('returns false when both userId and guestToken are null', () => {
    expect(isGuestTicket({ userId: null, guestToken: null })).toBe(false)
  })
})
