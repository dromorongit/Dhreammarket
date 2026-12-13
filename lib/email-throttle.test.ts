import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { shouldSendAuthEmail, emailThrottleStore } from '@/lib/email-throttle'

beforeEach(() => {
  emailThrottleStore.clear()
  vi.useRealTimers()
})

afterEach(() => {
  emailThrottleStore.clear()
  vi.useRealTimers()
})

describe('lib/email-throttle', () => {
  it('store keys never contain the raw email', () => {
    shouldSendAuthEmail('reset', 'User@Example.com')
    shouldSendAuthEmail('reset', 'Other@Example.com')
    const knownEmails = ['user@example.com', 'other@example.com']
    for (const key of emailThrottleStore.keys()) {
      expect(typeof key).toBe('string')
      expect(key.length).toBe(16)
      expect(/^[0-9a-f]{16}$/.test(key)).toBe(true)
      const lower = key.toLowerCase()
      for (const raw of knownEmails) {
        expect(lower).not.toContain(raw)
      }
    }
  })

  it('allows 3 reset sends then returns allowed false on the 4th within an hour', () => {
    const email = 'a@example.com'
    for (let i = 1; i <= 3; i++) {
      const result = shouldSendAuthEmail('reset', email)
      expect(result.allowed).toBe(true)
      expect(result.retryAfterSeconds).toBe(0)
    }
    const throttled = shouldSendAuthEmail('reset', email)
    expect(throttled.allowed).toBe(false)
    expect(throttled.retryAfterSeconds).toBeGreaterThan(0)
  })

  it('allows 5 verify sends then returns allowed false on the 6th within an hour', () => {
    const email = 'b@example.com'
    for (let i = 1; i <= 5; i++) {
      const result = shouldSendAuthEmail('verify', email)
      expect(result.allowed).toBe(true)
      expect(result.retryAfterSeconds).toBe(0)
    }
    const throttled = shouldSendAuthEmail('verify', email)
    expect(throttled.allowed).toBe(false)
    expect(throttled.retryAfterSeconds).toBeGreaterThan(0)
  })

  it('keeps reset and verify purposes independent for the same address', () => {
    const email = 'c@example.com'
    for (let i = 0; i < 3; i++) shouldSendAuthEmail('reset', email)
    expect(shouldSendAuthEmail('reset', email).allowed).toBe(false)
    expect(shouldSendAuthEmail('verify', email).allowed).toBe(true)
  })

  it('does not throttle a different address', () => {
    const email = 'a@example.com'
    for (let i = 0; i < 3; i++) shouldSendAuthEmail('reset', email)
    expect(shouldSendAuthEmail('reset', email).allowed).toBe(false)
    expect(shouldSendAuthEmail('reset', 'b@example.com').allowed).toBe(true)
  })

  it('expires the entry after one hour', () => {
    const email = 'd@example.com'
    for (let i = 0; i < 3; i++) shouldSendAuthEmail('reset', email)
    expect(shouldSendAuthEmail('reset', email).allowed).toBe(false)
    const future = new Date(Date.now() + 60 * 60 * 1000 + 1000)
    vi.setSystemTime(future)
    const result = shouldSendAuthEmail('reset', email)
    expect(result.allowed).toBe(true)
    expect(result.retryAfterSeconds).toBe(0)
  })
})
