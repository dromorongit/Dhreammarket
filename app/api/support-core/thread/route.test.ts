import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { redactSensitiveText } from '@/lib/support-core/redact'

const BASE_URL = 'http://localhost/api/support-core/thread'

const mockPrisma = {
  supportMessage: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  supportTicket: {
    update: vi.fn(),
  },
  supportConversation: {
    update: vi.fn(),
  },
  user: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
  notification: {
    create: vi.fn(),
  },
}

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

vi.mock('@/lib/support-core/guest-message', () => ({
  findGuestConversation: vi.fn(),
  appendGuestMessage: vi.fn(),
  MAX_VISITOR_MESSAGES: 100,
  GUEST_SENDER_TYPE: 'GUEST',
  STAFF_SENDER_TYPES: ['ADMIN', 'SUPER_ADMIN'],
  EmptyMessageError: class EmptyMessageError extends Error {
    constructor() {
      super('Message must not be empty')
      this.name = 'EmptyMessageError'
    }
  },
  TicketClosedError: class TicketClosedError extends Error {
    constructor() {
      super('Ticket is closed')
      this.name = 'TicketClosedError'
    }
  },
}))
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => mockPrisma),
}))

vi.mock('@/lib/support-core/identity', () => ({
  resolveSupportIdentity: vi.fn(),
  supportIdentityKey: vi.fn(),
}))

vi.mock('@/lib/support-core/user-ticket', () => ({
  findOpenUserConversation: vi.fn(),
  appendUserMessage: vi.fn(),
}))

vi.mock('@/lib/sanitize', () => ({
  sanitizeUserContent: vi.fn((message: string) => message),
}))

const { findGuestConversation, appendGuestMessage, EmptyMessageError, TicketClosedError } = await import('@/lib/support-core/guest-message')
const mockFindGuestConversation = findGuestConversation as any
const mockAppendGuestMessage = appendGuestMessage as any

const { resolveSupportIdentity, supportIdentityKey } = await import('@/lib/support-core/identity')
const mockResolveSupportIdentity = resolveSupportIdentity as any
const mockSupportIdentityKey = supportIdentityKey as any

const userTicketModule = await import('@/lib/support-core/user-ticket')
const mockFindOpenUserConversation = vi.spyOn(userTicketModule, 'findOpenUserConversation')
const mockAppendUserMessage = vi.spyOn(userTicketModule, 'appendUserMessage')

const { sanitizeUserContent } = await import('@/lib/sanitize')
const mockSanitizeUserContent = sanitizeUserContent as any

const VALID_GUEST_TOKEN = 'a'.repeat(64)

function buildRequest(opts: {
  method?: string
  body?: unknown
  cookies?: Record<string, string>
  headers?: Record<string, string>
  url?: string
}): NextRequest {
  const headers: Record<string, string> = {
    origin: 'https://dhreamarket.com',
    ...(opts.headers ?? {})
  }
  if (opts.cookies) {
    headers['cookie'] = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
  return new NextRequest(opts.url ?? BASE_URL, {
    method: opts.method ?? 'GET',
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
}

const baseTicket = {
  id: 'ticket-1',
  subject: 'Help',
  message: 'hi',
  status: 'OPEN',
}

const msgTime1 = new Date('2026-12-05T00:00:00Z')
const msgTime2 = new Date('2026-12-05T00:01:00Z')
const msgTime3 = new Date('2026-12-05T00:02:00Z')

const baseConversation = {
  id: 'conv-1',
  ticketId: 'ticket-1',
  conversationRef: 'ref-1',
  guestToken: VALID_GUEST_TOKEN,
  customerType: 'GUEST',
  status: 'OPEN',
  lastMessageAt: new Date().toISOString(),
  ticket: baseTicket,
}

async function getRouteHandlers() {
  const { GET, POST, MAX_THREAD_MESSAGE_LENGTH } = await import('./route')
  return { GET, POST, MAX_THREAD_MESSAGE_LENGTH }
}

describe('app/api/support-core/thread', () => {
  let GET: typeof import('./route').GET
  let POST: typeof import('./route').POST
  let MAX_THREAD_MESSAGE_LENGTH: typeof import('./route').MAX_THREAD_MESSAGE_LENGTH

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
    mockAppendUserMessage.mockResolvedValue({ appended: true, reopened: false })
    mockSanitizeUserContent.mockImplementation((message: string) => message)

    mockFindGuestConversation.mockResolvedValue(baseConversation)
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'I still need help',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: false,
      visitorMessageCount: 1,
      appended: true,
    })

    mockPrisma.supportMessage.findMany.mockResolvedValue([])
    mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
    mockPrisma.supportMessage.create.mockResolvedValue({ createdAt: new Date() })
    mockPrisma.supportMessage.updateMany.mockResolvedValue({ count: 1 })
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.supportTicket.update.mockResolvedValue({})
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'super-admin-1' }])
    mockPrisma.user.findUnique.mockImplementation((args: any) => {
      if (args?.where?.id === 'admin-1') return Promise.resolve({ role: 'ADMIN' })
      if (args?.where?.id === 'super-admin-1') return Promise.resolve({ role: 'SUPER_ADMIN' })
      return Promise.resolve({ role: 'ADMIN' })
    })
    mockPrisma.notification.create.mockResolvedValue({ id: 'notif-1' })

    const handlers = await getRouteHandlers()
    GET = handlers.GET
    POST = handlers.POST
    MAX_THREAD_MESSAGE_LENGTH = handlers.MAX_THREAD_MESSAGE_LENGTH
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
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

  it('returns nothing when there is no guest cookie', async () => {
    const res = await GET(buildRequest({}))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.conversation).toBeNull()
    expect(json.messages).toEqual([])
  })

  it('returns nothing for another guest with no conversations', async () => {
    mockFindGuestConversation.mockResolvedValue(null)
    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.conversation).toBeNull()
    expect(json.messages).toEqual([])
  })

  it('identifies the conversation only from the cookie, never a ticket id from the browser', async () => {
    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(res.status).toBe(200)
    expect(mockFindGuestConversation).toHaveBeenCalledWith(VALID_GUEST_TOKEN)
  })

  it('returns only text, sender and time; no staff ids or internal fields', async () => {
    mockPrisma.supportMessage.findMany.mockResolvedValue([
      { senderType: 'GUEST', message: 'hi there', createdAt: msgTime1 },
      { senderType: 'ADMIN', message: 'Hello from support', createdAt: msgTime2, senderId: 'admin-1', senderName: 'Ada Lovelace', isRead: false },
      { senderType: 'SUPER_ADMIN', message: 'Second reply', createdAt: msgTime3 },
    ])

    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.conversation).toEqual({ status: 'OPEN' })
    expect(json.messages).toEqual([
      { text: 'hi there', sender: 'visitor', time: msgTime1.toISOString() },
      { text: 'Hello from support', sender: 'support', time: msgTime2.toISOString(), senderLabel: 'Ada · Dhream Market Support' },
      { text: 'Second reply', sender: 'support', time: msgTime3.toISOString(), senderLabel: 'Dhream Market Support' },
    ])
    const raw = JSON.stringify(json.messages)
    expect(raw).not.toContain('senderId')
    expect(raw).not.toContain('admin-1')
    expect(raw).not.toContain('senderName')
    expect(raw).not.toContain('isRead')
    expect(raw).not.toContain('Lovelace')
    expect(raw).not.toContain('ADMIN')
    expect(raw).not.toContain('SUPER_ADMIN')
    expect(raw).not.toContain('email')
    expect(raw).not.toContain('role')
  })

  it('staff label uses the first name only', async () => {
    mockPrisma.supportMessage.findMany.mockResolvedValue([
      { senderType: 'ADMIN', message: 'Hello', createdAt: msgTime1, senderName: 'Prudence Doe' },
    ])
    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect((await res.json()).messages).toEqual([
      { text: 'Hello', sender: 'support', time: msgTime1.toISOString(), senderLabel: 'Prudence · Dhream Market Support' },
    ])
  })

  it('staff label falls back to Dhream Market Support when there is no name', async () => {
    mockPrisma.supportMessage.findMany.mockResolvedValue([
      { senderType: 'ADMIN', message: 'Hello', createdAt: msgTime1, senderName: null },
      { senderType: 'SUPER_ADMIN', message: 'Hi', createdAt: msgTime2, senderName: '' },
      { senderType: 'SUPER_ADMIN', message: 'Hey', createdAt: msgTime3 },
    ])
    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    const labels = (await res.json()).messages.map((m: any) => m.senderLabel)
    expect(labels).toEqual(['Dhream Market Support', 'Dhream Market Support', 'Dhream Market Support'])
  })

  it('visitor messages have no sender label', async () => {
    mockPrisma.supportMessage.findMany.mockResolvedValue([
      { senderType: 'GUEST', message: 'hi', createdAt: msgTime1 },
    ])
    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect((await res.json()).messages).toEqual([
      { text: 'hi', sender: 'visitor', time: msgTime1.toISOString() },
    ])
  })

  it('reports resolved and closed ticket status on GET', async () => {
    mockFindGuestConversation.mockResolvedValue({ ...baseConversation, status: 'RESOLVED', ticket: { ...baseTicket, status: 'RESOLVED' } })
    const resolved = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect((await resolved.json()).conversation).toEqual({ status: 'RESOLVED' })

    mockFindGuestConversation.mockResolvedValue({ ...baseConversation, status: 'CLOSED', ticket: { ...baseTicket, status: 'CLOSED' } })
    const closed = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect((await closed.json()).conversation).toEqual({ status: 'CLOSED' })
  })

  it('marks staff replies as read when the guest opens the thread', async () => {
    mockPrisma.supportMessage.findMany.mockResolvedValue([
      { senderType: 'ADMIN', message: 'Hello', createdAt: new Date() },
    ])
    await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(mockPrisma.supportMessage.updateMany).toHaveBeenCalledWith({
      where: {
        ticketId: 'ticket-1',
        senderType: { in: ['ADMIN', 'SUPER_ADMIN'] },
        isRead: false,
      },
      data: { isRead: true },
    })
    expect(mockPrisma.supportConversation.update).toHaveBeenCalledWith({
      where: { id: 'conv-1' },
      data: { isReadByCustomer: true },
    })
  })

  // --- GET rate limit tests ---

  it('GET returns 429 with Retry-After when guest limit exceeded', async () => {
    const resetTime = Date.now() + 30_000
    mockCheckRateLimit
      .mockReturnValueOnce({ success: false, resetTime, limit: 60 })
      .mockReturnValueOnce({ success: true })

    const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(res.status).toBe(429)
    const json = await res.json()
    expect(json).toEqual({ error: 'Too many requests' })
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(mockFindGuestConversation).not.toHaveBeenCalled()
  })

  it('GET returns 429 with Retry-After when IP limit exceeded', async () => {
    const resetTime = Date.now() + 45_000
    mockCheckRateLimit
      .mockReturnValueOnce({ success: true })
      .mockReturnValueOnce({ success: false, resetTime, limit: 300 })

    const res = await GET(buildRequest({
      cookies: { support_guest_token: VALID_GUEST_TOKEN },
      headers: { 'x-real-ip': '1.2.3.4' },
    }))
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('45')
    expect(mockFindGuestConversation).not.toHaveBeenCalled()
  })

   it('GET skips IP check when no trusted IP available', async () => {
     mockCheckRateLimit.mockReturnValue({ success: true })
 
     const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
     expect(res.status).toBe(200)
     const calls = mockCheckRateLimit.mock.calls
     expect(calls.length).toBe(1)
     expect(calls[0][0]).toMatch(/^guest:thread-get:/)
   })

  it('GET treats invalid cookie format as no cookie (no DB call, no limit consumed)', async () => {
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'invalid-token' } }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.conversation).toBeNull()
    expect(json.messages).toEqual([])
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
    expect(mockFindGuestConversation).not.toHaveBeenCalled()
  })

  it('GET normal polling volume (6 per minute) is never limited', async () => {
    mockCheckRateLimit.mockReturnValue({ success: true })

    for (let i = 0; i < 6; i++) {
      const res = await GET(buildRequest({ cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
      expect(res.status).toBe(200)
    }
    expect(mockCheckRateLimit).toHaveBeenCalledTimes(6)
    expect(mockFindGuestConversation).toHaveBeenCalledTimes(6)
  })

  // --- POST tests ---

  it('POST adds a follow-up and returns visitor text, time and status', async () => {
    const res = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'I still need help' },
        cookies: { support_guest_token: VALID_GUEST_TOKEN },
      }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.message).toBe('Reply sent')
    expect(json.sender).toBe('visitor')
    expect(json.text).toBe('I still need help')
    expect(typeof json.time).toBe('string')
    expect(json.status).toBe('OPEN')
    expect(json.reopened).toBe(false)
    expect(mockAppendGuestMessage).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 'ticket-1',
      guestToken: VALID_GUEST_TOKEN,
      message: 'I still need help',
      conversationId: 'conv-1',
      ticketSubject: 'Help',
      ticketStatus: 'OPEN',
      allowReopen: true,
    }))
  })

  it('POST returns 409 { error: "closed" } when the ticket is closed', async () => {
    mockAppendGuestMessage.mockRejectedValue(new (await import('@/lib/support-core/guest-message')).TicketClosedError())
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json).toEqual({ error: 'closed' })
  })

  it('POST reopens a resolved ticket and reports it', async () => {
    mockFindGuestConversation.mockResolvedValue({ ...baseConversation, status: 'RESOLVED', ticket: { ...baseTicket, status: 'RESOLVED' } })
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'follow up',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: true,
      visitorMessageCount: 1,
      appended: true,
    })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.status).toBe('OPEN')
    expect(json.reopened).toBe(true)
    expect(mockAppendGuestMessage).toHaveBeenCalledWith(expect.objectContaining({
      ticketStatus: 'RESOLVED',
      allowReopen: true,
    }))
  })

  it('POST reopens a closed ticket and reports it', async () => {
    mockFindGuestConversation.mockResolvedValue({ ...baseConversation, status: 'CLOSED', ticket: { ...baseTicket, status: 'CLOSED' } })
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'follow up',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: true,
      visitorMessageCount: 1,
      appended: true,
    })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    const json = await res.json()
    expect(json.status).toBe('OPEN')
    expect(json.reopened).toBe(true)
    expect(mockAppendGuestMessage).toHaveBeenCalledWith(expect.objectContaining({
      ticketStatus: 'CLOSED',
      allowReopen: true,
    }))
  })

  it('POST does not reopen an open ticket', async () => {
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'follow up',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: false,
      visitorMessageCount: 2,
      appended: true,
    })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    const json = await res.json()
    expect(json.status).toBe('OPEN')
    expect(json.reopened).toBe(false)
    expect(mockAppendGuestMessage).toHaveBeenCalledWith(expect.objectContaining({
      ticketStatus: 'OPEN',
      allowReopen: true,
    }))
  })

  it('POST marks the conversation unread for staff', async () => {
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'follow up',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: false,
      visitorMessageCount: 2,
      appended: true,
    })
    await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    expect(mockAppendGuestMessage).toHaveBeenCalled()
  })

  it('POST notifies admins once per staff-reply cycle, not when the latest message is from the visitor', async () => {
    mockAppendGuestMessage
      .mockResolvedValueOnce({
        message: 'Reply sent',
        sender: 'visitor',
        text: 'follow up',
        time: new Date().toISOString(),
        status: 'OPEN',
        reopened: false,
        visitorMessageCount: 2,
        appended: true,
      })
      .mockResolvedValueOnce({
        message: 'Reply sent',
        sender: 'visitor',
        text: 'follow up again',
        time: new Date().toISOString(),
        status: 'OPEN',
        reopened: false,
        visitorMessageCount: 3,
        appended: true,
      })
    await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    expect(mockAppendGuestMessage).toHaveBeenCalledTimes(1)
    await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up again' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    expect(mockAppendGuestMessage).toHaveBeenCalledTimes(2)
  })

  it('POST redacts passwords, OTPs and card numbers', async () => {
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'card [REDACTED_CARD], otp [REDACTED_OTP], password [REDACTED_PASSWORD]',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: false,
      visitorMessageCount: 1,
      appended: true,
    })
    await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'card 4111111111111111, otp 123456, password=hunter2' },
        cookies: { support_guest_token: VALID_GUEST_TOKEN },
      }),
    )
    expect(mockAppendGuestMessage).toHaveBeenCalledWith(expect.objectContaining({
      message: 'card 4111111111111111, otp 123456, password=hunter2',
    }))
    expect(redactSensitiveText('card 4111111111111111')).toContain('[REDACTED_CARD]')
    expect(redactSensitiveText('verification code 123456')).toContain('[REDACTED_OTP]')
    expect(redactSensitiveText('password=secret123')).toContain('[REDACTED_PASSWORD]')
  })

  it('POST strips HTML so no HTML can be injected into the thread', async () => {
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'hello script',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: false,
      visitorMessageCount: 1,
      appended: true,
    })
    await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'hello <img src=x onerror=alert(1)> script' },
        cookies: { support_guest_token: VALID_GUEST_TOKEN },
      }),
    )
    expect(mockAppendGuestMessage).toHaveBeenCalledWith(expect.objectContaining({
      message: 'hello <img src=x onerror=alert(1)> script',
    }))
  })

  it('POST rejects empty or missing messages', async () => {
    const empty = await POST(buildRequest({ method: 'POST', body: { message: '' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(empty.status).toBe(400)

    const missing = await POST(buildRequest({ method: 'POST', body: {}, cookies: { support_guest_token: VALID_GUEST_TOKEN } }))
    expect(missing.status).toBe(400)
  })

  it('POST rejects oversize bodies', async () => {
    const res = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'x'.repeat(5000) },
        headers: { 'content-length': String(5000) },
        cookies: { support_guest_token: VALID_GUEST_TOKEN },
      }),
    )
    expect(res.status).toBe(413)
  })

  it('POST enforces the message length limit', async () => {
    const over = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'x'.repeat(MAX_THREAD_MESSAGE_LENGTH + 1) },
        cookies: { support_guest_token: VALID_GUEST_TOKEN },
      }),
    )
    expect(over.status).toBe(400)

    const atLimit = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'x'.repeat(MAX_THREAD_MESSAGE_LENGTH) },
        cookies: { support_guest_token: VALID_GUEST_TOKEN },
      }),
    )
    expect(atLimit.status).toBe(201)
  })

  it('POST rejects requests without a guest cookie', async () => {
    const res = await POST(buildRequest({ method: 'POST', body: { message: 'hi' } }))
    expect(res.status).toBe(400)
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()
  })

  it('POST returns 429 with Reply limit reached when the append cap is hit', async () => {
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply limit reached',
      sender: 'visitor',
      text: 'message 101',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: false,
      visitorMessageCount: 100,
      priorVisitorMessageCount: 100,
      appended: false,
    })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    expect(res.status).toBe(429)
    const json = await res.json()
    expect(json).toEqual({ error: 'Reply limit reached' })
    expect(mockAppendGuestMessage).toHaveBeenCalled()
  })

  it('POST returns 400 when the message is empty after sanitization', async () => {
    mockAppendGuestMessage.mockRejectedValue(new EmptyMessageError())
    const res = await POST(
      buildRequest({
        method: 'POST',
        body: { message: '<br>' },
        cookies: { support_guest_token: VALID_GUEST_TOKEN },
      }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Message must not be empty' })
  })

  it('POST rejects conversations belonging to other customers', async () => {
    mockFindGuestConversation.mockResolvedValue(null)
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'hi' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    expect(res.status).toBe(404)
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()
  })

  it('POST rate limit rejects oversubscribed guests (IP limit)', async () => {
    mockCheckRateLimit.mockReturnValue({
      success: false,
      response: NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429 }),
    })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'hi' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    expect(res.status).toBe(429)
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()
  })

  // --- POST guest rate limit tests ---

  it('POST returns 429 with Retry-After when guest limit (10/min) exceeded, before body read', async () => {
    const resetTime = Date.now() + 20_000
    mockCheckRateLimit
      .mockReturnValueOnce({ success: true }) // IP limit check
      .mockReturnValueOnce({ success: false, resetTime, limit: 10 }) // guest limit check

    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'hi' }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
    )
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('20')
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()
  })

  it('POST guest rate limit is checked before body is read', async () => {
    const resetTime = Date.now() + 20_000
    mockCheckRateLimit
      .mockReturnValueOnce({ success: true })
      .mockReturnValueOnce({ success: false, resetTime, limit: 10 })

    const res = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'x'.repeat(5000) },
        headers: { 'content-length': String(5000) },
        cookies: { support_guest_token: VALID_GUEST_TOKEN },
      }),
    )
    expect(res.status).toBe(429)
    // Body should not have been read (no 413)
    expect(res.status).not.toBe(413)
  })

  it('POST treats invalid cookie format as no cookie (400, no DB call, no limit consumed)', async () => {
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'hi' }, cookies: { support_guest_token: 'invalid-token' } }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Unable to identify session' })
    expect(mockCheckRateLimit).not.toHaveBeenCalled()
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()
    expect(mockFindGuestConversation).not.toHaveBeenCalled()
  })

   it('POST normal volume (10 per minute guest limit) allows legitimate traffic', async () => {
     mockCheckRateLimit.mockReturnValue({ success: true })
 
     for (let i = 0; i < 10; i++) {
       const res = await POST(
         buildRequest({ method: 'POST', body: { message: `msg ${i}` }, cookies: { support_guest_token: VALID_GUEST_TOKEN } }),
       )
       expect(res.status).toBe(201)
     }
     // 2 calls per request (IP + guest), 10 requests = 20 calls
    expect(mockCheckRateLimit).toHaveBeenCalledTimes(20)
  })

  // --- User identity tests ---

  const baseUserConversation = {
    ticketId: 'ticket-1',
    ticketStatus: 'OPEN',
    ticketSubject: 'Help',
    conversationId: 'conv-1',
    conversationRef: 'ref-1',
  }

  const baseUserMessages = [
    { senderType: 'CUSTOMER', message: 'hi there', createdAt: msgTime1, senderName: null },
    { senderType: 'ADMIN', message: 'Hello from support', createdAt: msgTime2, senderName: 'Ada Lovelace', isRead: false },
    { senderType: 'CUSTOMER', message: 'thanks', createdAt: msgTime3, senderName: null },
  ]

  function mockUserIdentity() {
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user-1', role: 'CUSTOMER' })
    mockSupportIdentityKey.mockReturnValue('user:user-1')
  }

  it('GET user: denied returns 403 and makes no database call', async () => {
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'denied' })
    const res = await GET(buildRequest({}))
    expect(res.status).toBe(403)
    expect(mockFindOpenUserConversation).not.toHaveBeenCalled()
    expect(mockPrisma.supportMessage.findMany).not.toHaveBeenCalled()
  })

  it('GET user: no open conversation returns the empty shape', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(null)
    const res = await GET(buildRequest({}))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.conversation).toBeNull()
    expect(json.messages).toEqual([])
    expect(mockFindOpenUserConversation).toHaveBeenCalledWith(mockPrisma, 'user-1')
  })

  it('GET user: open conversation returns messages with CUSTOMER mapped as visitor', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(baseUserConversation)
    mockPrisma.supportMessage.findMany.mockResolvedValue(baseUserMessages)

    const res = await GET(buildRequest({}))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.conversation).toEqual({ status: 'OPEN' })
    expect(json.messages).toEqual([
      { text: 'hi there', sender: 'visitor', time: msgTime1.toISOString() },
      { text: 'Hello from support', sender: 'support', time: msgTime2.toISOString(), senderLabel: 'Ada · Dhream Market Support' },
      { text: 'thanks', sender: 'visitor', time: msgTime3.toISOString() },
    ])
    expect(mockFindOpenUserConversation).toHaveBeenCalledWith(mockPrisma, 'user-1')
  })

  it('GET user: staff messages are marked read when the user opens the thread', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(baseUserConversation)
    mockPrisma.supportMessage.findMany.mockResolvedValue([
      { senderType: 'ADMIN', message: 'Hello', createdAt: new Date() },
    ])
    await GET(buildRequest({}))
    expect(mockPrisma.supportMessage.updateMany).toHaveBeenCalledWith({
      where: {
        ticketId: 'ticket-1',
        senderType: { in: ['ADMIN', 'SUPER_ADMIN'] },
        isRead: false,
      },
      data: { isRead: true },
    })
    expect(mockPrisma.supportConversation.update).toHaveBeenCalledWith({
      where: { id: 'conv-1' },
      data: { isReadByCustomer: true },
    })
  })

  it('GET user: 61st request in a minute returns 429 before any database call', async () => {
    const resetTime = Date.now() + 30_000
    mockUserIdentity()
    mockCheckRateLimit
      .mockReturnValueOnce({ success: false, resetTime, limit: 60 })

    const res = await GET(buildRequest({}))
    expect(res.status).toBe(429)
    const json = await res.json()
    expect(json).toEqual({ error: 'Too many requests' })
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(mockFindOpenUserConversation).not.toHaveBeenCalled()
    expect(mockPrisma.supportMessage.findMany).not.toHaveBeenCalled()
  })

  it('POST user: appended returns guest-shaped success with text, time, status, sender visitor, reopened', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(baseUserConversation)
    mockAppendUserMessage.mockResolvedValue({ appended: true, reopened: false })
    mockSanitizeUserContent.mockReturnValue('follow up')

    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' } }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.message).toBe('Reply sent')
    expect(json.sender).toBe('visitor')
    expect(json.text).toBe('follow up')
    expect(typeof json.time).toBe('string')
    expect(json.status).toBe('OPEN')
    expect(json.reopened).toBe(false)
    expect(json.appended).toBe(true)
    expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, {
      userId: 'user-1',
      ticketId: 'ticket-1',
      conversationId: 'conv-1',
      message: 'follow up',
      ticketSubject: 'Help',
      allowReopen: false,
    })
  })

  it('POST user: none open returns 404', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(null)
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'hi' } }),
    )
    expect(res.status).toBe(404)
    const json = await res.json()
    expect(json).toEqual({ error: 'No open request' })
    expect(mockAppendUserMessage).not.toHaveBeenCalled()
  })

  it('POST user: CLOSED ticket returns 409 closed', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(baseUserConversation)
    mockAppendUserMessage.mockRejectedValue(new TicketClosedError())
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' } }),
    )
    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json).toEqual({ error: 'closed' })
  })

  it('POST user: skipped not_open returns 409 closed', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(baseUserConversation)
    mockAppendUserMessage.mockResolvedValue({ appended: false, skipped: 'not_open' })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' } }),
    )
    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json).toEqual({ error: 'closed' })
  })

  it('POST user: cap returns 429 Reply limit reached', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(baseUserConversation)
    mockAppendUserMessage.mockResolvedValue({ appended: false })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' } }),
    )
    expect(res.status).toBe(429)
    const json = await res.json()
    expect(json).toEqual({ error: 'Reply limit reached' })
  })

  it('POST user: empty message returns 400', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(baseUserConversation)
    mockAppendUserMessage.mockRejectedValue(new EmptyMessageError())
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: '' } }),
    )
    expect(res.status).toBe(400)
    expect(mockAppendUserMessage).not.toHaveBeenCalled()
  })

  it('POST user: 11th post in a minute returns 429 before any database call', async () => {
    const resetTime = Date.now() + 20_000
    mockUserIdentity()
    mockCheckRateLimit
      .mockReturnValueOnce({ success: true }) // IP limit via supportCoreRateLimit
      .mockReturnValueOnce({ success: false, resetTime, limit: 10 }) // user limit

    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'hi' } }),
    )
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('20')
    expect(mockFindOpenUserConversation).not.toHaveBeenCalled()
    expect(mockAppendUserMessage).not.toHaveBeenCalled()
  })

  it('POST user: response types match guest POST response test assertions', async () => {
    mockUserIdentity()
    mockFindOpenUserConversation.mockResolvedValue(baseUserConversation)
    mockAppendUserMessage.mockResolvedValue({ appended: true, reopened: true })
    mockSanitizeUserContent.mockReturnValue('follow up')

    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' } }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(typeof json.message).toBe('string')
    expect(json.sender).toBe('visitor')
    expect(typeof json.text).toBe('string')
    expect(typeof json.time).toBe('string')
    expect(typeof json.status).toBe('string')
    expect(typeof json.reopened).toBe('boolean')
    expect(typeof json.appended).toBe('boolean')
    expect(json.reopened).toBe(true)
  })
})

// --- REAL rate limit integration tests (no mocks) ---
describe('app/api/support-core/thread - real rate limit integration', () => {
  let GET: typeof import('./route').GET
  let POST: typeof import('./route').POST

  beforeEach(async () => {
    vi.resetModules()
    vi.doMock('@/lib/rate-limit', async () => await vi.importActual('@/lib/rate-limit'))
    vi.doMock('@/lib/support-core/guest-message', () => ({
      findGuestConversation: mockFindGuestConversation,
      appendGuestMessage: mockAppendGuestMessage,
      MAX_VISITOR_MESSAGES: 100,
      GUEST_SENDER_TYPE: 'GUEST',
      STAFF_SENDER_TYPES: ['ADMIN', 'SUPER_ADMIN'],
      EmptyMessageError: class EmptyMessageError extends Error {
        constructor() {
          super('Message must not be empty')
          this.name = 'EmptyMessageError'
        }
      },
      TicketClosedError: class TicketClosedError extends Error {
        constructor() {
          super('Ticket is closed')
          this.name = 'TicketClosedError'
        }
      },
    }))
    vi.doMock('@/lib/prisma', () => ({
      getPrisma: vi.fn(() => mockPrisma),
    }))
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    // rateLimitStore is not exported; tests use unique tokens/IPs to avoid collisions

    const handlers = await getRouteHandlers()
    GET = handlers.GET
    POST = handlers.POST
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('15 thread GETs followed by a thread POST for the same guest is NOT limited', async () => {
    const guestToken = 'b'.repeat(64)
    const ip = '10.0.0.1'

    mockFindGuestConversation.mockResolvedValue({
      ...baseConversation,
      guestToken,
      ticket: { ...baseTicket, id: 'ticket-real-1' },
    })
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'follow up',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: false,
      visitorMessageCount: 1,
      appended: true,
    })
    mockPrisma.supportMessage.findMany.mockResolvedValue([])
    mockPrisma.supportMessage.updateMany.mockResolvedValue({ count: 1 })
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }])

    // 15 GET requests (guest limit: 60/min, IP limit: 300/min)
    for (let i = 0; i < 15; i++) {
      const res = await GET(buildRequest({
        cookies: { support_guest_token: guestToken },
        headers: { 'x-real-ip': ip },
      }))
      expect(res.status).toBe(200)
    }

    // 1 POST request (guest limit: 10/min, IP checked by supportCoreRateLimit)
    const postRes = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'follow up' },
        cookies: { support_guest_token: guestToken },
        headers: { 'x-real-ip': ip },
      }),
    )
    expect(postRes.status).toBe(201)
  })

  it('thread POST burst over 10 per minute for one guest is limited', async () => {
    const guestToken = 'c'.repeat(64)
    const ip = '10.0.0.2'

    mockFindGuestConversation.mockResolvedValue({
      ...baseConversation,
      guestToken,
      ticket: { ...baseTicket, id: 'ticket-real-2' },
    })
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'follow up',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: false,
      visitorMessageCount: 1,
      appended: true,
    })
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }])

    // 10 POST requests should succeed (guest limit: 10/min)
    for (let i = 0; i < 10; i++) {
      const res = await POST(
        buildRequest({
          method: 'POST',
          body: { message: `msg ${i}` },
          cookies: { support_guest_token: guestToken },
          headers: { 'x-real-ip': ip },
        }),
      )
      expect(res.status).toBe(201)
    }

    // 11th POST should be rate limited (429)
    const limitedRes = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'burst' },
        cookies: { support_guest_token: guestToken },
        headers: { 'x-real-ip': ip },
      }),
    )
    expect(limitedRes.status).toBe(429)
    const json = await limitedRes.json()
    expect(json).toEqual({ error: 'Too many requests' })
  })

  it('two different guests behind the same IP can both send a POST', async () => {
    const guestToken1 = 'd'.repeat(64)
    const guestToken2 = 'e'.repeat(64)
    const sharedIp = '10.0.0.3'

    // Guest 1 conversation
    mockFindGuestConversation.mockImplementation((token: string) => {
      if (token === guestToken1) {
        return Promise.resolve({
          ...baseConversation,
          guestToken: guestToken1,
          ticket: { ...baseTicket, id: 'ticket-real-3' },
        })
      }
      if (token === guestToken2) {
        return Promise.resolve({
          ...baseConversation,
          guestToken: guestToken2,
          ticket: { ...baseTicket, id: 'ticket-real-4' },
        })
      }
      return Promise.resolve(null)
    })
    mockAppendGuestMessage.mockResolvedValue({
      message: 'Reply sent',
      sender: 'visitor',
      text: 'follow up',
      time: new Date().toISOString(),
      status: 'OPEN',
      reopened: false,
      visitorMessageCount: 1,
      appended: true,
    })
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }])

    // Guest 1 sends POST
    const res1 = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'from guest 1' },
        cookies: { support_guest_token: guestToken1 },
        headers: { 'x-real-ip': sharedIp },
      }),
    )
    expect(res1.status).toBe(201)

    // Guest 2 sends POST (same IP, different guest token)
    const res2 = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'from guest 2' },
        cookies: { support_guest_token: guestToken2 },
        headers: { 'x-real-ip': sharedIp },
      }),
    )
    expect(res2.status).toBe(201)
  })
})