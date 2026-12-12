import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit } from '@/lib/rate-limit'
import { sanitizeUserContent } from '@/lib/sanitize'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/auth-middleware', () => ({ verifyToken: vi.fn() }))
vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rate-limit')>()
  return {
    ...actual,
    rateLimit: vi.fn(() => () => ({ success: true })),
  }
})
vi.mock('@/lib/sanitize', () => ({ sanitizeUserContent: vi.fn((message: string) => message) }))

const mockGetPrisma = getPrisma as any
const mockVerifyToken = verifyToken as any
const mockRateLimit = rateLimit as any

const mockPrisma = vi.hoisted(() => ({
  supportConversation: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  supportTicket: { create: vi.fn() },
  supportMessage: { create: vi.fn() },
}))

const VALID_BODY = { message: 'help', subject: 'hi', type: 'GENERAL' }

// Valid 64-hex guest token, unique per suffix.
function makeToken(suffix: string): string {
  const hex = Buffer.from(suffix).toString('hex')
  return (hex + 'a'.repeat(64)).slice(0, 64)
}

function buildRequest(opts: {
  cookies?: Record<string, string>
  ip?: string
  body?: unknown
}): NextRequest {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (opts.ip) {
    headers['x-real-ip'] = opts.ip
  }
  if (opts.cookies) {
    headers.cookie = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
  return new NextRequest('http://localhost/api/support/conversations', {
    method: 'POST',
    headers,
    body: JSON.stringify(opts.body ?? VALID_BODY),
  })
}

const ticketPayload = {
  id: 'ticket-1',
  subject: 'hi',
  message: 'help',
  type: 'GENERAL',
  status: 'OPEN',
  priority: 'MEDIUM',
  createdAt: new Date(),
  updatedAt: new Date(),
}

describe('POST /api/support/conversations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockRateLimit.mockReturnValue(() => ({ success: true }))
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    mockPrisma.supportConversation.findFirst.mockResolvedValue(null)
    mockPrisma.supportTicket.create.mockResolvedValue(ticketPayload)
    mockPrisma.supportConversation.create.mockResolvedValue({ conversationRef: 'ref-1' })
    mockPrisma.supportMessage.create.mockResolvedValue({ id: 'msg-1', createdAt: new Date() })
    mockPrisma.supportConversation.update.mockResolvedValue({})
  })

  it('guest: 11th new ticket from one IP in a day returns 429 with Retry-After', async () => {
    const ip = '1.0.0.1'
    let lastRes: Response | null = null
    let createCount = 0
    for (let i = 1; i <= 11; i++) {
      const res = await POST(buildRequest({ cookies: { support_guest_token: makeToken(`t1-${i}`) }, ip }))
      lastRes = res
      if (res.status === 201) createCount++
    }

    expect(lastRes!.status).toBe(429)
    expect(lastRes!.headers.get('Retry-After')).not.toBeNull()
    expect(await lastRes!.json()).toEqual({ error: 'Too many requests. Please try again later.' })
    expect(createCount).toBe(10)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(10)
    expect(mockPrisma.supportConversation.findFirst).toHaveBeenCalledTimes(11)
  })

  it('guest: existing open conversation returns 200 even when the IP cap is exhausted', async () => {
    const ip = '1.0.0.2'
    const existingToken = makeToken('existing')
    const existingConversation = {
      id: 'ref-existing',
      ticketId: 'ticket-existing',
      conversationRef: 'ref-existing',
      customerType: 'GUEST',
      guestToken: existingToken,
      ticket: { id: 'ticket-existing', userId: null, status: 'OPEN' },
    }
    mockPrisma.supportConversation.findFirst.mockImplementation((args: any) => {
      if (args?.where?.guestToken === existingToken) {
        return Promise.resolve(existingConversation)
      }
      return Promise.resolve(null)
    })

    // Exhaust the IP daily cap with 10 new guests.
    for (let i = 1; i <= 10; i++) {
      const res = await POST(buildRequest({ cookies: { support_guest_token: makeToken(`t2-${i}`) }, ip }))
      expect(res.status).toBe(201)
    }

    // A request resuming an existing open conversation bypasses the cap.
    const existingRes = await POST(buildRequest({ cookies: { support_guest_token: existingToken }, ip }))
    expect(existingRes.status).toBe(200)
    expect(await existingRes.json()).toEqual({
      message: 'Conversation already in progress',
      ticket: existingConversation.ticket,
      conversationRef: existingConversation.conversationRef,
      customerType: 'GUEST',
    })

    // A brand new guest is still capped.
    const cappedRes = await POST(buildRequest({ cookies: { support_guest_token: makeToken('t2-new') }, ip }))
    expect(cappedRes.status).toBe(429)
    expect(cappedRes.headers.get('Retry-After')).not.toBeNull()
  })

  it('guest: null/unknown IP skips the daily cap', async () => {
    let createCount = 0
    for (let i = 1; i <= 12; i++) {
      const res = await POST(buildRequest({ cookies: { support_guest_token: makeToken(`t3-${i}`) } }))
      expect(res.status).toBe(201)
      if (res.status === 201) createCount++
    }
    expect(createCount).toBe(12)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(12)
  })

  it('customer: never affected by the IP cap or guest limits', async () => {
    const ip = '1.0.0.4'
    mockVerifyToken.mockResolvedValue({
      authenticated: true,
      userId: 'user-1',
      role: 'CUSTOMER',
      sessionId: 'sess-1',
    })

    // Exhaust the IP daily cap with 10 guests first.
    for (let i = 1; i <= 10; i++) {
      const res = await POST(buildRequest({ cookies: { support_guest_token: makeToken(`t4-${i}`) }, ip }))
      expect(res.status).toBe(201)
    }

    const res = await POST(
      buildRequest({ cookies: { token: 'customer-token' }, ip, body: VALID_BODY }),
    )

    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ message: 'Conversation created successfully', customerType: 'CUSTOMER' })
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(11)
  })
})
