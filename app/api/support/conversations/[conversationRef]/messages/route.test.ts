import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit } from '@/lib/rate-limit'
import { sanitizeUserContent } from '@/lib/sanitize'
import { MAX_VISITOR_MESSAGES } from '@/lib/support-core/guest-message'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/auth-middleware', () => ({ verifyToken: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: vi.fn(() => () => ({ success: true })) }))
vi.mock('@/lib/sanitize', () => ({ sanitizeUserContent: vi.fn((message: string) => message) }))

const mockGetPrisma = getPrisma as any
const mockVerifyToken = verifyToken as any
const mockRateLimit = rateLimit as any

const mockPrisma = vi.hoisted(() => ({
  supportConversation: { findUnique: vi.fn(), update: vi.fn() },
  supportTicket: { update: vi.fn() },
  supportMessage: { count: vi.fn(), create: vi.fn() },
}))

const CONVERSATION_REF = 'conv-ref-1'
const TICKET_ID = 'ticket-1'

function buildRequest(opts: {
  body?: unknown
  cookies?: Record<string, string>
}): NextRequest {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(opts.headers ?? {}),
  }
  if (opts.cookies) {
    headers.cookie = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
  return new NextRequest(`http://localhost/api/support/conversations/${CONVERSATION_REF}/messages`, {
    method: 'POST',
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
}

function paramsFor() {
  return { params: Promise.resolve({ conversationRef: CONVERSATION_REF }) }
}

const guestConversation = {
  id: CONVERSATION_REF,
  ticketId: TICKET_ID,
  ticket: { id: TICKET_ID, userId: null, status: 'OPEN' },
  customerType: 'GUEST',
  guestToken: 'guest-abc',
}

const customerConversation = {
  id: CONVERSATION_REF,
  ticketId: TICKET_ID,
  ticket: { id: TICKET_ID, userId: 'user-1', status: 'OPEN' },
  customerType: 'CUSTOMER',
  guestToken: null,
}

describe('POST /api/support/conversations/[conversationRef]/messages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockRateLimit.mockReturnValue(() => ({ success: true }))
    mockVerifyToken.mockResolvedValue({ authenticated: false })

    mockPrisma.supportConversation.findUnique.mockResolvedValue(guestConversation)
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.supportMessage.create.mockResolvedValue({ id: 'msg-1', createdAt: new Date() })
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.supportTicket.update.mockResolvedValue({})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('guest: 409 on a CLOSED ticket', async () => {
    mockPrisma.supportConversation.findUnique.mockResolvedValue({
      ...guestConversation,
      ticket: { ...guestConversation.ticket, status: 'CLOSED' },
    })

    const res = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: 'guest-abc' } }),
      paramsFor(),
    )

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'closed' })
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
  })

  it('guest: 429 at the visitor message cap', async () => {
    mockPrisma.supportMessage.count.mockResolvedValue(MAX_VISITOR_MESSAGES)

    const res = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: 'guest-abc' } }),
      paramsFor(),
    )

    expect(res.status).toBe(429)
    expect(await res.json()).toEqual({ error: 'Reply limit reached' })
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
  })

  it('guest: OPEN ticket still posts', async () => {
    const res = await POST(
      buildRequest({ body: { message: 'help' }, cookies: { support_guest_token: 'guest-abc' } }),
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
      buildRequest({ body: { message: 'help' }, cookies: { token: 'customer-token' } }),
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
      buildRequest({ body: { message: 'help' }, cookies: { token: 'customer-token' } }),
      paramsFor(),
    )

    expect(res.status).toBe(201)
    expect(mockPrisma.supportMessage.create).toHaveBeenCalled()
  })
})
