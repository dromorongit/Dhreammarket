import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST, GET } from './route'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit } from '@/lib/rate-limit'
import { sanitizeUserContent } from '@/lib/sanitize'
import { MAX_VISITOR_MESSAGES } from '@/lib/support-core/guest-message'
import { buildGuestKey, sha256HexFirst16 } from '@/lib/support-core/guest-rate-limit'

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
  supportConversation: { findUnique: vi.fn(), update: vi.fn() },
  supportTicket: { update: vi.fn() },
  supportMessage: { count: vi.fn(), create: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
}))

function makeToken(suffix: string): string {
  const hex = Buffer.from(suffix).toString('hex')
  return (hex + 'a'.repeat(64)).slice(0, 64)
}

const CONVERSATION_REF = 'conv-ref-1'
const TICKET_ID = 'ticket-1'

function buildRequest(opts: {
  method?: 'GET' | 'POST'
  body?: unknown
  cookies?: Record<string, string>
  ip?: string
  headers?: Record<string, string>
}): NextRequest {
  const method = opts.method ?? 'POST'
  const headers: Record<string, string> = {
    ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
    ...(opts.ip ? { 'x-real-ip': opts.ip } : {}),
    ...(opts.headers ?? {}),
  }
  if (opts.cookies) {
    headers.cookie = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
  return new NextRequest(`http://localhost/api/support/conversations/${CONVERSATION_REF}/messages`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
}

function paramsFor() {
  return { params: Promise.resolve({ conversationRef: CONVERSATION_REF }) }
}

const customerConversation = {
  id: CONVERSATION_REF,
  ticketId: TICKET_ID,
  ticket: { id: TICKET_ID, userId: 'user-1', status: 'OPEN' },
  customerType: 'CUSTOMER',
  guestToken: null,
}

function guestConvo(token: string) {
  return {
    id: CONVERSATION_REF,
    ticketId: TICKET_ID,
    ticket: { id: TICKET_ID, userId: null, status: 'OPEN' },
    customerType: 'GUEST',
    guestToken: token,
  }
}

describe('POST /api/support/conversations/[conversationRef]/messages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockRateLimit.mockReturnValue(() => ({ success: true }))
    mockVerifyToken.mockResolvedValue({ authenticated: false })

    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.supportMessage.findMany.mockResolvedValue([])
    mockPrisma.supportMessage.updateMany.mockResolvedValue({})
    mockPrisma.supportMessage.create.mockResolvedValue({ id: 'msg-1', createdAt: new Date() })
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.supportTicket.update.mockResolvedValue({})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('guest: 409 on a CLOSED ticket', async () => {
    const token = makeToken('m1')
    mockPrisma.supportConversation.findUnique.mockResolvedValue({
      ...guestConvo(token),
      ticket: { ...guestConvo(token).ticket, status: 'CLOSED' },
    })

    const res = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: token }, ip: '1.0.0.1' }),
      paramsFor(),
    )

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'closed' })
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
  })

  it('guest: 429 at the visitor message cap', async () => {
    const token = makeToken('m2')
    mockPrisma.supportConversation.findUnique.mockResolvedValue(guestConvo(token))
    mockPrisma.supportMessage.count.mockResolvedValue(MAX_VISITOR_MESSAGES)

    const res = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: token }, ip: '1.0.0.2' }),
      paramsFor(),
    )

    expect(res.status).toBe(429)
    expect(await res.json()).toEqual({ error: 'Reply limit reached' })
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
  })

  it('guest: OPEN ticket still posts', async () => {
    const token = makeToken('m3')
    mockPrisma.supportConversation.findUnique.mockResolvedValue(guestConvo(token))

    const res = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: token }, ip: '1.0.0.3' }),
      paramsFor(),
    )

    expect(res.status).toBe(201)
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ticketId: TICKET_ID,
          senderType: 'GUEST',
          senderId: null,
          message: 'help',
          isRead: false,
        }),
      }),
    )
    expect(mockPrisma.supportConversation.update).toHaveBeenCalled()
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
      where: { id: TICKET_ID },
      data: { updatedAt: expect.any(Date) },
    })
  })

  it('customer is unaffected by a CLOSED ticket', async () => {
    mockVerifyToken.mockResolvedValue({
      authenticated: true,
      userId: 'user-1',
      role: 'CUSTOMER',
      sessionId: 'sess-1',
    })
    mockPrisma.supportConversation.findUnique.mockResolvedValue({
      ...customerConversation,
      ticket: { ...customerConversation.ticket, status: 'CLOSED' },
    })

    const res = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { token: 'customer-token' }, ip: '1.0.0.4' }),
      paramsFor(),
    )

    expect(res.status).toBe(201)
    expect(mockPrisma.supportMessage.create).toHaveBeenCalled()
  })

  it('customer is unaffected at the visitor message cap', async () => {
    mockVerifyToken.mockResolvedValue({
      authenticated: true,
      userId: 'user-1',
      role: 'CUSTOMER',
      sessionId: 'sess-1',
    })
    mockPrisma.supportMessage.count.mockResolvedValue(MAX_VISITOR_MESSAGES)
    mockPrisma.supportConversation.findUnique.mockResolvedValue(customerConversation)

    const res = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { token: 'customer-token' }, ip: '1.0.0.5' }),
      paramsFor(),
    )

    expect(res.status).toBe(201)
    expect(mockPrisma.supportMessage.create).toHaveBeenCalled()
  })

  it('customer is unaffected by guest rate limits', async () => {
    mockVerifyToken.mockResolvedValue({
      authenticated: true,
      userId: 'user-1',
      role: 'CUSTOMER',
      sessionId: 'sess-1',
    })
    mockPrisma.supportConversation.findUnique.mockResolvedValue(customerConversation)

    for (let i = 1; i <= 11; i++) {
      const res = await POST(
        buildRequest({ body: { message: 'help' }, cookies: { token: 'customer-token' }, ip: '1.0.0.6' }),
        paramsFor(),
      )
      expect(res.status).toBe(201)
    }
  })

  it('guest: 15 GETs followed by a POST is not limited', async () => {
    const ip = '1.0.0.7'
    const token = makeToken('m6a')
    mockPrisma.supportConversation.findUnique.mockResolvedValue(guestConvo(token))

    for (let i = 1; i <= 15; i++) {
      const res = await GET(
        buildRequest({ method: 'GET', cookies: { support_guest_token: token }, ip }),
        paramsFor(),
      )
      expect(res.status).toBe(200)
    }

    const postRes = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: token }, ip }),
      paramsFor(),
    )
    expect(postRes.status).toBe(201)
  })

  it('guest: a burst of 11 POSTs is limited on the 11th', async () => {
    const ip = '1.0.0.7b'
    const token = makeToken('m6b')
    mockPrisma.supportConversation.findUnique.mockResolvedValue(guestConvo(token))
    let lastRes: Response | null = null
    for (let i = 1; i <= 11; i++) {
      lastRes = await POST(
        buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: token }, ip }),
        paramsFor(),
      )
    }
    expect(lastRes!.status).toBe(429)
    expect(lastRes!.headers.get('Retry-After')).not.toBeNull()
  })

  it('guest: messages GET 61st request in a minute returns 429 before any prisma call', async () => {
    const ip = '1.0.0.8'
    const token = makeToken('m5')
    mockPrisma.supportConversation.findUnique.mockResolvedValue(guestConvo(token))

    for (let i = 1; i <= 60; i++) {
      const res = await GET(
        buildRequest({ method: 'GET', cookies: { support_guest_token: token }, ip }),
        paramsFor(),
      )
      expect(res.status).toBe(200)
    }

    const callsBefore = mockPrisma.supportConversation.findUnique.mock.calls.length
    const res = await GET(
      buildRequest({ method: 'GET', cookies: { support_guest_token: token }, ip }),
      paramsFor(),
    )

    expect(res.status).toBe(429)
    expect(mockPrisma.supportConversation.findUnique.mock.calls.length).toBe(callsBefore)
    expect(await res.json()).toEqual({ error: 'Too many requests' })
  })

  it('messages GET invalid cookie format returns 404 with zero prisma calls', async () => {
    const res = await GET(
      buildRequest({ method: 'GET', cookies: { support_guest_token: 'not-a-valid-token' }, ip: '1.0.0.9' }),
      paramsFor(),
    )

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Conversation not found' })
    expect(mockPrisma.supportConversation.findUnique).not.toHaveBeenCalled()
  })

  it('messages POST invalid cookie format returns 404 with zero prisma calls', async () => {
    const res = await POST(
      buildRequest({
        body: { message: 'help' },
        cookies: { support_guest_token: 'not-a-valid-token' },
        ip: '1.0.0.10',
      }),
      paramsFor(),
    )

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Conversation not found' })
    expect(mockPrisma.supportConversation.findUnique).not.toHaveBeenCalled()
  })

  it('rate-limit store key never contains the raw token', async () => {
    const token = makeToken('m8')
    const key = buildGuestKey('legacy-messages-post', token)
    expect(key).not.toContain(token)
    expect(key).toContain(sha256HexFirst16(token))
    expect(key).toMatch(/^guest:legacy-messages-post:[0-9a-f]{16}$/)

    const ip = '1.0.0.11'
    const tokenA = makeToken('m8a')
    const tokenB = makeToken('m8b')
    let resolveToken = tokenA
    mockPrisma.supportConversation.findUnique.mockImplementation(() => {
      return Promise.resolve(guestConvo(resolveToken))
    })

    for (let i = 1; i <= 10; i++) {
      const res = await POST(
        buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: tokenA }, ip }),
        paramsFor(),
      )
      expect(res.status).toBe(201)
    }
    const limitedA = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: tokenA }, ip }),
      paramsFor(),
    )
    expect(limitedA.status).toBe(429)

    resolveToken = tokenB
    const resB = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: tokenB }, ip }),
      paramsFor(),
    )
    expect(resB.status).not.toBe(429)
  })
})
