import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createHash } from 'crypto'
import {
  isLoggedInChloeEnabled,
  CHLOE_USER_ROLES,
  resolveSupportIdentity,
  supportIdentityKey,
  type SupportIdentity,
} from '@/lib/support-core/identity'

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

import { verifyToken } from '@/lib/auth-middleware'

const mockVerifyToken = verifyToken as any

const customerOutcome = { authenticated: true, userId: 'user_123', role: 'CUSTOMER' as const, sessionId: 'sess_1' }

function requestWithCookies(cookies: Record<string, string>, extraHeaders: Record<string, string> = {}): NextRequest {
  const cookieHeader = Object.entries(cookies)
    .map(([key, value]) => `${key}=${value}`)
    .join('; ')
  const headers: Record<string, string> = { ...extraHeaders }
  if (cookieHeader) headers['cookie'] = cookieHeader
  return new NextRequest('http://localhost/api/support/identity', { headers })
}

describe('lib/support-core/identity', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('isLoggedInChloeEnabled', () => {
    it('defaults to false', () => {
      expect(isLoggedInChloeEnabled()).toBe(false)
    })

    it('is true only when SUPPORT_CORE_LOGGED_IN is on', () => {
      vi.stubEnv('SUPPORT_CORE_LOGGED_IN', 'on')
      expect(isLoggedInChloeEnabled()).toBe(true)

      vi.stubEnv('SUPPORT_CORE_LOGGED_IN', 'off')
      expect(isLoggedInChloeEnabled()).toBe(false)

      vi.stubEnv('SUPPORT_CORE_LOGGED_IN', '1')
      expect(isLoggedInChloeEnabled()).toBe(false)
    })
  })

  describe('CHLOE_USER_ROLES', () => {
    it('contains exactly the customer-facing roles', () => {
      expect(CHLOE_USER_ROLES).toEqual(['CUSTOMER', 'VENDOR', 'INFLUENCER'] as const)
    })
  })

  describe('resolveSupportIdentity - no session', () => {
    it('returns guest with a valid support_guest_token cookie', async () => {
      mockVerifyToken.mockResolvedValue({ authenticated: false, reason: 'no_secret' })
      const token = 'a'.repeat(64)
      const req = requestWithCookies({ 'support_guest_token': token })
      const identity = await resolveSupportIdentity(req)
      expect(identity.kind).toBe('guest')
      if (identity.kind === 'guest') {
        expect(identity.guestToken).toBe(token)
      }
    })

    it('returns guest without a guest cookie', async () => {
      mockVerifyToken.mockResolvedValue({ authenticated: false, reason: 'no_secret' })
      const req = requestWithCookies({})
      const identity = await resolveSupportIdentity(req)
      expect(identity.kind).toBe('guest')
      if (identity.kind === 'guest') {
        expect(identity.guestToken).toBeNull()
      }
    })

    it('returns guestToken null for a malformed cookie', async () => {
      mockVerifyToken.mockResolvedValue({ authenticated: false, reason: 'no_secret' })
      const req = requestWithCookies({ 'support_guest_token': 'not-hex-too-short' })
      const identity = await resolveSupportIdentity(req)
      expect(identity.kind).toBe('guest')
      if (identity.kind === 'guest') {
        expect(identity.guestToken).toBeNull()
      }
    })
  })

  describe('resolveSupportIdentity - flag off', () => {
    it('denies a valid CUSTOMER session when the flag is off', async () => {
      vi.stubEnv('SUPPORT_CORE_LOGGED_IN', 'off')
      mockVerifyToken.mockResolvedValue(customerOutcome)
      const req = requestWithCookies({ token: 'valid-session-token' })
      const identity = await resolveSupportIdentity(req)
      expect(identity).toEqual({ kind: 'denied' })
    })
  })

  describe('resolveSupportIdentity - flag on', () => {
    beforeEach(() => {
      vi.stubEnv('SUPPORT_CORE_LOGGED_IN', 'on')
    })

    it('resolves CUSTOMER to user with verified id and role', async () => {
      mockVerifyToken.mockResolvedValue(customerOutcome)
      const req = requestWithCookies({ token: 'valid-session-token' })
      const identity = await resolveSupportIdentity(req)
      expect(identity).toEqual({ kind: 'user', userId: 'user_123', role: 'CUSTOMER' })
    })

    it('resolves VENDOR to user with verified id and role', async () => {
      mockVerifyToken.mockResolvedValue({ ...customerOutcome, role: 'VENDOR' })
      const req = requestWithCookies({ token: 'valid-session-token' })
      const identity = await resolveSupportIdentity(req)
      expect(identity).toEqual({ kind: 'user', userId: 'user_123', role: 'VENDOR' })
    })

    it('resolves INFLUENCER to user with verified id and role', async () => {
      mockVerifyToken.mockResolvedValue({ ...customerOutcome, role: 'INFLUENCER' })
      const req = requestWithCookies({ token: 'valid-session-token' })
      const identity = await resolveSupportIdentity(req)
      expect(identity).toEqual({ kind: 'user', userId: 'user_123', role: 'INFLUENCER' })
    })

    it('denies ADMIN', async () => {
      mockVerifyToken.mockResolvedValue({ ...customerOutcome, role: 'ADMIN' })
      const req = requestWithCookies({ token: 'valid-session-token' })
      const identity = await resolveSupportIdentity(req)
      expect(identity).toEqual({ kind: 'denied' })
    })

    it('denies SUPER_ADMIN', async () => {
      mockVerifyToken.mockResolvedValue({ ...customerOutcome, role: 'SUPER_ADMIN' })
      const req = requestWithCookies({ token: 'valid-session-token' })
      const identity = await resolveSupportIdentity(req)
      expect(identity).toEqual({ kind: 'denied' })
    })

    it('denies an unknown role', async () => {
      mockVerifyToken.mockResolvedValue({ ...customerOutcome, role: 'UNKNOWN_ROLE' as any })
      const req = requestWithCookies({ token: 'valid-session-token' })
      const identity = await resolveSupportIdentity(req)
      expect(identity).toEqual({ kind: 'denied' })
    })
  })

  describe('resolveSupportIdentity - forged inputs ignored', () => {
    it('ignores forged x-user-id header, body field and query parameter', async () => {
      vi.stubEnv('SUPPORT_CORE_LOGGED_IN', 'on')
      mockVerifyToken.mockResolvedValue(customerOutcome)
      const req = new NextRequest('http://localhost/api/support/identity?userId=forged-query', {
        method: 'POST',
        headers: { cookie: 'token=valid-session-token', 'x-user-id': 'forged-header' },
        body: JSON.stringify({ userId: 'forged-body' }),
      })
      const identity = await resolveSupportIdentity(req)
      expect(identity).toEqual({ kind: 'user', userId: 'user_123', role: 'CUSTOMER' })
    })
  })

  describe('resolveSupportIdentity - verifier throwing', () => {
    it('returns guest when the verifier throws', async () => {
      vi.stubEnv('SUPPORT_CORE_LOGGED_IN', 'on')
      mockVerifyToken.mockRejectedValue(new Error('verifier exploded'))
      const token = 'a'.repeat(64)
      const req = requestWithCookies({ token: 'any-token', 'support_guest_token': token })
      const identity = await resolveSupportIdentity(req)
      expect(identity.kind).toBe('guest')
      if (identity.kind === 'guest') {
        expect(identity.guestToken).toBe(token)
      }
    })
  })

  describe('supportIdentityKey', () => {
    it('returns user:<userId> for users', () => {
      const identity: SupportIdentity = { kind: 'user', userId: 'user_123', role: 'CUSTOMER' }
      expect(supportIdentityKey(identity)).toBe('user:user_123')
    })

    it('returns guest:<sha256 first 16> for guests with a token', () => {
      const token = 'a'.repeat(64)
      const expected = `guest:${createHash('sha256').update(token).digest('hex').slice(0, 16)}`
      const identity: SupportIdentity = { kind: 'guest', guestToken: token }
      expect(supportIdentityKey(identity)).toBe(expected)
    })

    it('guest key never contains the raw token', () => {
      const token = 'b'.repeat(64)
      const identity: SupportIdentity = { kind: 'guest', guestToken: token }
      const key = supportIdentityKey(identity)
      expect(key).not.toBeNull()
      if (key) expect(key).not.toContain(token)
    })

    it('returns null for a guest without a token', () => {
      const identity: SupportIdentity = { kind: 'guest', guestToken: null }
      expect(supportIdentityKey(identity)).toBeNull()
    })

    it('returns null for denied', () => {
      const identity: SupportIdentity = { kind: 'denied' }
      expect(supportIdentityKey(identity)).toBeNull()
    })
  })
})
