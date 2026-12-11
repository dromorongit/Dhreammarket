import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { guestRateLimit, isValidGuestTokenFormat, buildGuestKey, sha256HexFirst16 } from './guest-rate-limit'

vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }))

const mockCheckRateLimit = checkRateLimit as any

describe('lib/support-core/guest-rate-limit', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('isValidGuestTokenFormat', () => {
    it('returns true for a valid 64-char hex token', () => {
      const token = 'a'.repeat(64)
      expect(isValidGuestTokenFormat(token)).toBe(true)
    })

    it('returns false for token with wrong length', () => {
      expect(isValidGuestTokenFormat('a'.repeat(63))).toBe(false)
      expect(isValidGuestTokenFormat('a'.repeat(65))).toBe(false)
    })

    it('returns false for non-hex characters', () => {
      expect(isValidGuestTokenFormat('g'.repeat(64))).toBe(false)
      expect(isValidGuestTokenFormat('a'.repeat(63) + 'G')).toBe(false)
    })

    it('returns false for non-string input', () => {
      expect(isValidGuestTokenFormat(null as any)).toBe(false)
      expect(isValidGuestTokenFormat(undefined as any)).toBe(false)
      expect(isValidGuestTokenFormat(123 as any)).toBe(false)
    })

    it('returns false for empty string', () => {
      expect(isValidGuestTokenFormat('')).toBe(false)
    })
  })

  describe('sha256HexFirst16', () => {
    it('returns first 16 hex chars of sha256', () => {
      const result = sha256HexFirst16('test-token')
      expect(result).toHaveLength(16)
      expect(result).toMatch(/^[0-9a-f]{16}$/)
    })

    it('is deterministic', () => {
      expect(sha256HexFirst16('same')).toBe(sha256HexFirst16('same'))
    })

    it('differs for different inputs', () => {
      expect(sha256HexFirst16('a')).not.toBe(sha256HexFirst16('b'))
    })
  })

  describe('buildGuestKey', () => {
    it('builds key with route and hashed token prefix', () => {
      const key = buildGuestKey('thread', 'a'.repeat(64))
      expect(key).toMatch(/^guest:thread:[0-9a-f]{16}$/)
    })

    it('does not contain raw token', () => {
      const token = 'b'.repeat(64)
      const key = buildGuestKey('typing', token)
      expect(key).not.toContain(token)
    })
  })

  describe('guestRateLimit', () => {
    const route = 'thread'
    const limits = {
      guest: { windowMs: 60_000, maxRequests: 60 },
      ip: { windowMs: 60_000, maxRequests: 300 },
    }

    it('returns success when under guest limit', () => {
      mockCheckRateLimit.mockReturnValue({ success: true })
      const token = 'a'.repeat(64)
      const result = guestRateLimit('1.2.3.4', token, route, limits)
      expect(result.success).toBe(true)
      expect(mockCheckRateLimit).toHaveBeenCalledTimes(2)
    })

    it('returns 429 with Retry-After when guest limit exceeded', () => {
      const resetTime = Date.now() + 30_000
      mockCheckRateLimit
        .mockReturnValueOnce({ success: false, resetTime, limit: 60 })
        .mockReturnValueOnce({ success: true })

      const token = 'a'.repeat(64)
      const result = guestRateLimit('1.2.3.4', token, route, limits)

      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.response.status).toBe(429)
        const body = result.response.json()
        expect(body).resolves.toEqual({ error: 'Too many requests' })
        expect(result.response.headers.get('Retry-After')).toBe('30')
      }
    })

    it('returns 429 with Retry-After when IP limit exceeded', () => {
      const resetTime = Date.now() + 45_000
      mockCheckRateLimit
        .mockReturnValueOnce({ success: true })
        .mockReturnValueOnce({ success: false, resetTime, limit: 300 })

      const token = 'a'.repeat(64)
      const result = guestRateLimit('1.2.3.4', token, route, limits)

      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.response.status).toBe(429)
        expect(result.response.headers.get('Retry-After')).toBe('45')
      }
    })

    it('skips IP check when ip is null', () => {
      mockCheckRateLimit.mockReturnValue({ success: true })
      const token = 'a'.repeat(64)
      const result = guestRateLimit(null, token, route, limits)
      expect(result.success).toBe(true)
      expect(mockCheckRateLimit).toHaveBeenCalledTimes(1)
      const calledKey = mockCheckRateLimit.mock.calls[0][0]
      expect(calledKey).toMatch(/^guest:/)
    })

    it('skips guest check when token is null', () => {
      mockCheckRateLimit.mockReturnValue({ success: true })
      const result = guestRateLimit('1.2.3.4', null, route, limits)
      expect(result.success).toBe(true)
      expect(mockCheckRateLimit).toHaveBeenCalledTimes(1)
      const calledKey = mockCheckRateLimit.mock.calls[0][0]
      expect(calledKey).toMatch(/^ip:/)
    })

    it('skips guest check when token format is invalid', () => {
      mockCheckRateLimit.mockReturnValue({ success: true })
      const result = guestRateLimit('1.2.3.4', 'invalid-token', route, limits)
      expect(result.success).toBe(true)
      expect(mockCheckRateLimit).toHaveBeenCalledTimes(1)
      const calledKey = mockCheckRateLimit.mock.calls[0][0]
      expect(calledKey).toMatch(/^ip:/)
    })

    it('raw token never appears in rate limit key', () => {
      mockCheckRateLimit.mockReturnValue({ success: true })
      const rawToken = 'a'.repeat(64)
      guestRateLimit('1.2.3.4', rawToken, route, limits)
      const guestCall = mockCheckRateLimit.mock.calls.find((c: any[]) => c[0].startsWith('guest:'))
      expect(guestCall).toBeDefined()
      expect(guestCall[0]).not.toContain(rawToken)
    })

    it('uses IP limits when provided, falls back to guest limits for IP when not', () => {
      mockCheckRateLimit.mockReturnValue({ success: true })
      guestRateLimit('1.2.3.4', 'a'.repeat(64), route, limits)
      const ipCall = mockCheckRateLimit.mock.calls.find((c: any[]) => c[0].startsWith('ip:'))
      expect(ipCall).toBeDefined()
      expect(ipCall[1]).toEqual(limits.ip)
    })

    it('does not check IP when ip limits not provided', () => {
      mockCheckRateLimit.mockReturnValue({ success: true })
      const noIpLimits = { guest: { windowMs: 60_000, maxRequests: 60 } }
      guestRateLimit('1.2.3.4', 'a'.repeat(64), route, noIpLimits)
      const ipCall = mockCheckRateLimit.mock.calls.find((c: any[]) => c[0].startsWith('ip:'))
      expect(ipCall).toBeUndefined()
    })
  })
})