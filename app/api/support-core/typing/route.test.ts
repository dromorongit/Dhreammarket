import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { recordTyping, getTyping, clearTyping } from '@/lib/support-core/typing'

const BASE_URL = 'http://localhost/api/support-core/typing'

const { mockCheckRateLimit, rateLimitConfig } = vi.hoisted(() => ({
  mockCheckRateLimit: vi.fn(),
  rateLimitConfig: { useReal: false },
}))

vi.mock('@/lib/rate-limit', async () => {
  if (rateLimitConfig.useReal) {
    return await vi.importActual('@/lib/rate-limit')
  }
  return { checkRateLimit: mockCheckRateLimit }
})

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
const mockGetPrisma = getPrisma as any

vi.mock('@/lib/support-core/identity', () => ({
  resolveSupportIdentity: vi.fn(),
  supportIdentityKey: vi.fn(),
}))

vi.mock('@/lib/support-core/user-ticket', () => ({
  findOpenUserConversation: vi.fn(),
}))

const mockPrisma = vi.hoisted(() => ({
  supportConversation: {
    findFirst: vi.fn(),
  },
}))

const VALID_GUEST_TOKEN = 'a'.repeat(64)

import { resolveSupportIdentity, supportIdentityKey } from '@/lib/support-core/identity'
const mockResolveSupportIdentity = resolveSupportIdentity as any
const mockSupportIdentityKey = supportIdentityKey as any

import { findOpenUserConversation } from '@/lib/support-core/user-ticket'
const mockFindOpenUserConversation = findOpenUserConversation as any

function buildRequest(opts: {
  cookies?: Record<string, string>
  headers?: Record<string, string>
}): NextRequest {
  const headers: Record<string, string> = {
    origin: 'https://dhreamarket.com',
    ...(opts.headers ?? {}),
  }
  if (opts.cookies) {
    headers['cookie'] = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
  return new NextRequest(BASE_URL, {
    method: 'GET',
    headers,
  })
}

const baseConversation = {
  id: 'conv-1',
  ticketId: 'ticket-1',
  customerType: 'GUEST',
  guestToken: VALID_GUEST_TOKEN,
  status: 'OPEN',
  ticket: { id: 'ticket-1', status: 'OPEN' },
}

async function getRouteHandlers() {
  const { GET } = await import('./route')
  return { GET }
}

describe('app/api/support-core/typing', () => {
  let GET: typeof import('./route').GET

  beforeEach(async () => {
    rateLimitConfig.useReal = false
    vi.resetAllMocks()
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    mockCheckRateLimit.mockReturnValue({ success: true })

    mockResolveSupportIdentity.mockImplementation(async (request: NextRequest) => {
      if (request.cookies.get('token')?.value) {
        return { kind: 'denied' }
      }
      return { kind: 'guest', guestToken: null }
    })
    mockSupportIdentityKey.mockReturnValue(null)
    mockFindOpenUserConversation.mockResolvedValue(null)

    mockGetPrisma.mockReturnValue(mockPrisma)
    mockPrisma.supportConversation.findFirst.mockResolvedValue(baseConversation)

    const handlers = await getRouteHandlers()
    GET = handlers.GET
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    clearTyping('ticket-1')
    clearTyping('ticket-2')
  })

  it('returns 404 when the flag is off', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'off')
    const res = await GET(buildRequest({}))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('returns 404 when the flag is unset', async () => {
    vi.unstubAllEnvs()
    const res = await GET(buildRequest({}))
    expect(res.status).toBe(404)
  })

  it('rejects logged-in visitors (anonymous only)', async () => {
    const res = await GET(buildRequest({ cookies: { token: 'logged-in-token' } }))
    expect(res.status).toBe(403)
  })

  it('rejects cross-origin requests', async () => {
    const res = await GET(buildRequest({ headers: { origin: 'https://evil.example' } }))
    expect(res.status).toBe(403)
  })

  it('returns not typing when there is no guest cookie', async () => {
    const res = await GET(buildRequest({}))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ typing: false })
  })

  it('returns not typing when the guest has no conversation', async () => {
    mockPrisma.supportConversation.findFirst.mockResolvedValue(null)
    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ typing: false })
  })

  it('returns typing true with the admin first name when a staff member is typing', async () => {
    recordTyping('ticket-1', 'Prudence')
    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ typing: true, name: 'Prudence' })
  })

  it('returns only typing and name fields', async () => {
    recordTyping('ticket-1', 'Prudence')
    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    const body = await res.json()
    expect(Object.keys(body).sort()).toEqual(['name', 'typing'])
  })

  it('visitor cannot read another guest typing status', async () => {
    recordTyping('ticket-2', 'Prudence')
    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(await res.json()).toEqual({ typing: false })
  })

  it('indicator expires after 6 seconds', async () => {
    vi.useFakeTimers()
    recordTyping('ticket-1', 'Prudence')
    expect(getTyping('ticket-1')).toEqual({ typing: true, name: 'Prudence' })

    vi.advanceTimersByTime(5999)
    expect(getTyping('ticket-1')).toEqual({ typing: true, name: 'Prudence' })

    vi.advanceTimersByTime(1)
    expect(getTyping('ticket-1')).toEqual({ typing: false })
    expect(getTyping('ticket-2')).toEqual({ typing: false })
  })

  it('resolves the conversation server-side from the cookie only', async () => {
    recordTyping('ticket-1', 'Prudence')
    await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(mockPrisma.supportConversation.findFirst).toHaveBeenCalledWith({
      where: { customerType: 'GUEST', guestToken: VALID_GUEST_TOKEN },
      include: { ticket: { select: { id: true, status: true } } },
      orderBy: { lastMessageAt: 'desc' },
    })
  })

  // --- Rate limit tests ---

  it('returns 429 with Retry-After when guest limit (120/min) exceeded', async () => {
    const resetTime = Date.now() + 30_000
    mockCheckRateLimit
      .mockReturnValueOnce({ success: false, resetTime, limit: 120 })
      .mockReturnValueOnce({ success: true })

    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(res.status).toBe(429)
    const json = await res.json()
    expect(json).toEqual({ error: 'Too many requests' })
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(mockPrisma.supportConversation.findFirst).not.toHaveBeenCalled()
  })

  it('returns 429 with Retry-After when IP limit (600/min) exceeded', async () => {
    const resetTime = Date.now() + 45_000
    mockCheckRateLimit
      .mockReturnValueOnce({ success: true })
      .mockReturnValueOnce({ success: false, resetTime, limit: 600 })

    const res = await GET(buildRequest({
      cookies: { support_guest_token: VALID_GUEST_TOKEN },
      headers: { 'x-real-ip': '1.2.3.4' },
    }))
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('45')
    expect(mockPrisma.supportConversation.findFirst).not.toHaveBeenCalled()
  })

   it('skips IP check when no trusted IP available', async () => {
     mockCheckRateLimit.mockReturnValue({ success: true })
 
     const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
     expect(res.status).toBe(200)
     const calls = mockCheckRateLimit.mock.calls
     expect(calls.length).toBe(1)
     expect(calls[0][0]).toMatch(/^guest:typing-get:/)
   })

  it('treats invalid cookie format as no cookie (no DB call, no limit consumed)', async () => {
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'invalid-token' } }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ typing: false })
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.findFirst).not.toHaveBeenCalled()
  })

  it('normal polling volume (20 per minute) is never limited', async () => {
    mockCheckRateLimit.mockReturnValue({ success: true })
    recordTyping('ticket-1', 'Prudence')

    for (let i = 0; i < 20; i++) {
      const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
      expect(res.status).toBe(200)
      expect((await res.json()).typing).toBe(true)
    }
    expect(mockCheckRateLimit).toHaveBeenCalledTimes(20)
    expect(mockPrisma.supportConversation.findFirst).toHaveBeenCalledTimes(20)
  })

  // --- User identity tests ---

  it('GET user: denied returns 403', async () => {
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'denied' })
    const res = await GET(buildRequest({}))
    expect(res.status).toBe(403)
    expect(mockFindOpenUserConversation).not.toHaveBeenCalled()
  })

  it('GET user: none open returns typing false', async () => {
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user-1', role: 'CUSTOMER' })
    mockSupportIdentityKey.mockReturnValue('user:user-1')
    mockFindOpenUserConversation.mockResolvedValue(null)

    const res = await GET(buildRequest({}))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ typing: false })
    expect(mockFindOpenUserConversation).toHaveBeenCalledWith(mockPrisma, 'user-1')
  })

  it('GET user: open one returns typing state keyed by ticket id', async () => {
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user-1', role: 'CUSTOMER' })
    mockSupportIdentityKey.mockReturnValue('user:user-1')
    mockFindOpenUserConversation.mockResolvedValue({
      ticketId: 'ticket-1',
      ticketStatus: 'OPEN',
      ticketSubject: 'Help',
      conversationId: 'conv-1',
      conversationRef: 'ref-1',
    })
    recordTyping('ticket-1', 'Prudence')

    const res = await GET(buildRequest({}))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ typing: true, name: 'Prudence' })
    expect(mockFindOpenUserConversation).toHaveBeenCalledWith(mockPrisma, 'user-1')
  })

  it('GET user: 121st request in a minute returns 429 before any database call', async () => {
    const resetTime = Date.now() + 30_000
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user-1', role: 'CUSTOMER' })
    mockSupportIdentityKey.mockReturnValue('user:user-1')
    mockCheckRateLimit.mockReturnValueOnce({ success: false, resetTime, limit: 120 })

    const res = await GET(buildRequest({}))
    expect(res.status).toBe(429)
    const json = await res.json()
    expect(json).toEqual({ error: 'Too many requests' })
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(mockFindOpenUserConversation).not.toHaveBeenCalled()
  })
 })

// --- REAL rate limit integration tests (no mocks) ---
describe('app/api/support-core/typing - real rate limit integration', () => {
  let GET: typeof import('./route').GET

  beforeEach(async () => {
    vi.resetModules()
    vi.doMock('@/lib/rate-limit', async () => await vi.importActual('@/lib/rate-limit'))
    vi.doMock('@/lib/support-core/typing', async () => await vi.importActual('@/lib/support-core/typing'))
    vi.doMock('@/lib/prisma', () => ({ getPrisma: vi.fn(() => mockPrisma) }))
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'guest', guestToken: null })
    mockSupportIdentityKey.mockReturnValue(null)
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    // rateLimitStore is not exported; tests use unique tokens/IPs to avoid collisions
    const { clearTyping } = await vi.importActual('@/lib/support-core/typing')
    clearTyping('ticket-real-typing-1')
    clearTyping('ticket-real-typing-2')

    const handlers = await getRouteHandlers()
    GET = handlers.GET
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    const { clearTyping } = await vi.importActual('@/lib/support-core/typing')
    clearTyping('ticket-real-typing-1')
    clearTyping('ticket-real-typing-2')
  })

  it('typing GET at 20 per minute is never limited', async () => {
    const guestToken = 'f'.repeat(64)
    const ip = '10.0.0.4'

    mockGetPrisma.mockReturnValue(mockPrisma)
    mockPrisma.supportConversation.findFirst.mockResolvedValue({
      ...baseConversation,
      guestToken,
      ticket: { id: 'ticket-real-typing-1', status: 'OPEN' },
    })

    const { recordTyping } = await vi.importActual('@/lib/support-core/typing')
    recordTyping('ticket-real-typing-1', 'Prudence')

    // 20 GET requests (guest limit: 120/min, IP limit: 600/min)
    for (let i = 0; i < 20; i++) {
      const res = await GET(buildRequest({
        cookies: { support_guest_token: guestToken },
        headers: { 'x-real-ip': ip },
      }))
      expect(res.status).toBe(200)
      expect((await res.json()).typing).toBe(true)
    }
  })
})