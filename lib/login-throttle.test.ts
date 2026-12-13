import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  isLoginBlocked,
  recordLoginFailure,
  clearLoginFailures,
  getLoginFailureCount,
  loginThrottleStore,
} from '@/lib/login-throttle'

beforeEach(() => {
  loginThrottleStore.clear()
  vi.useRealTimers()
})

afterEach(() => {
  loginThrottleStore.clear()
  vi.useRealTimers()
})

describe('lib/login-throttle', () => {
  it('store keys never contain the raw email', () => {
    recordLoginFailure('User@Example.com')
    recordLoginFailure('Other@Example.com')
    const knownEmails = ['user@example.com', 'other@example.com']
    for (const key of loginThrottleStore.keys()) {
      expect(typeof key).toBe('string')
      expect(key.length).toBe(16)
      expect(/^[0-9a-f]{16}$/.test(key)).toBe(true)
      const lower = key.toLowerCase()
      for (const raw of knownEmails) {
        expect(lower).not.toContain(raw)
      }
    }
  })

  it('allows 10 failures then blocks on the 11th attempt', () => {
    const email = 'a@example.com'
    for (let i = 1; i <= 10; i++) {
      const result = recordLoginFailure(email)
      expect(result.count).toBe(i)
      expect(isLoginBlocked(email).blocked).toBe(i === 10)
    }
    const blocked = isLoginBlocked(email)
    expect(blocked.blocked).toBe(true)
    if (blocked.blocked) {
      expect(typeof blocked.retryAfter).toBe('number')
      expect(blocked.retryAfter).toBeGreaterThan(0)
    }
  })

  it('does not block a different email', () => {
    const email = 'a@example.com'
    for (let i = 0; i < 10; i++) recordLoginFailure(email)
    expect(isLoginBlocked(email).blocked).toBe(true)
    expect(isLoginBlocked('b@example.com').blocked).toBe(false)
  })

  it('clears failures on successful login', () => {
    const email = 'c@example.com'
    for (let i = 0; i < 10; i++) recordLoginFailure(email)
    expect(isLoginBlocked(email).blocked).toBe(true)
    clearLoginFailures(email)
    expect(isLoginBlocked(email).blocked).toBe(false)
    expect(getLoginFailureCount(email)).toBe(0)
  })

  it('expires failures after the 15 minute window', () => {
    const email = 'd@example.com'
    recordLoginFailure(email)
    expect(isLoginBlocked(email).blocked).toBe(false)
    const future = new Date(Date.now() + 15 * 60 * 1000 + 1000)
    vi.setSystemTime(future)
    expect(isLoginBlocked(email).blocked).toBe(false)
    expect(getLoginFailureCount(email)).toBe(0)
  })
})
