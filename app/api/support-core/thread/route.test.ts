import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { GET, POST, MAX_THREAD_MESSAGE_LENGTH } from './route'
import { getPrisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rate-limit'
import { redactSensitiveText } from '@/lib/support-core/redact'

const BASE_URL = 'http://localhost/api/support-core/thread'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }))
const mockGetPrisma = getPrisma as any
const mockCheckRateLimit = checkRateLimit as any

const mockPrisma = vi.hoisted(() => ({
  supportConversation: {
    findFirst: vi.fn(),
    update: vi.fn(),
  },
  supportMessage: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  supportTicket: {
    update: vi.fn(),
  },
  user: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
  adminSettings: {
    findUnique: vi.fn(),
  },
  superAdminSettings: {
    findFirst: vi.fn(),
  },
  notification: {
    create: vi.fn(),
  },
}))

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
  guestToken: 'guest-token-abc',
  customerType: 'GUEST',
  status: 'OPEN',
  lastMessageAt: new Date().toISOString(),
  ticket: baseTicket,
}

describe('app/api/support-core/thread', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockCheckRateLimit.mockReturnValue({ success: true })

    mockPrisma.supportConversation.findFirst.mockResolvedValue(baseConversation)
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
    mockPrisma.adminSettings.findUnique.mockResolvedValue({ notifySupportTickets: true })
    mockPrisma.superAdminSettings.findFirst.mockResolvedValue({})
    mockPrisma.notification.create.mockResolvedValue({ id: 'notif-1' })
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
    mockPrisma.supportConversation.findFirst.mockResolvedValue(null)
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-xyz' } }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.conversation).toBeNull()
    expect(json.messages).toEqual([])
    expect(mockPrisma.supportMessage.findMany).not.toHaveBeenCalled()
  })

  it('identifies the conversation only from the cookie, never a ticket id from the browser', async () => {
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
    expect(res.status).toBe(200)
    expect(mockPrisma.supportConversation.findFirst).toHaveBeenCalledWith({
      where: { customerType: 'GUEST', guestToken: 'guest-token-abc' },
      include: { ticket: { select: { id: true, status: true, subject: true } } },
      orderBy: { lastMessageAt: 'desc' },
    })
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
  })

  it('returns only text, sender and time; no staff ids or internal fields', async () => {
    mockPrisma.supportMessage.findMany.mockResolvedValue([
      { senderType: 'GUEST', message: 'hi there', createdAt: msgTime1 },
      { senderType: 'ADMIN', message: 'Hello from support', createdAt: msgTime2, senderId: 'admin-1', senderName: 'Ada Lovelace', isRead: false },
      { senderType: 'SUPER_ADMIN', message: 'Second reply', createdAt: msgTime3 },
    ])

    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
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
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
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
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
    const labels = (await res.json()).messages.map((m: any) => m.senderLabel)
    expect(labels).toEqual(['Dhream Market Support', 'Dhream Market Support', 'Dhream Market Support'])
  })

  it('visitor messages have no sender label', async () => {
    mockPrisma.supportMessage.findMany.mockResolvedValue([
      { senderType: 'GUEST', message: 'hi', createdAt: msgTime1 },
    ])
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
    expect((await res.json()).messages).toEqual([
      { text: 'hi', sender: 'visitor', time: msgTime1.toISOString() },
    ])
  })

  it('reports resolved and closed ticket status on GET', async () => {
    mockPrisma.supportConversation.findFirst.mockResolvedValue({ ...baseConversation, status: 'RESOLVED', ticket: { ...baseTicket, status: 'RESOLVED' } })
    const resolved = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
    expect((await resolved.json()).conversation).toEqual({ status: 'RESOLVED' })

    mockPrisma.supportConversation.findFirst.mockResolvedValue({ ...baseConversation, status: 'CLOSED', ticket: { ...baseTicket, status: 'CLOSED' } })
    const closed = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
    expect((await closed.json()).conversation).toEqual({ status: 'CLOSED' })
  })

  it('marks staff replies as read when the guest opens the thread', async () => {
    mockPrisma.supportMessage.findMany.mockResolvedValue([
      { senderType: 'ADMIN', message: 'Hello', createdAt: new Date() },
    ])
    await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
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

  it('POST adds a follow-up and returns visitor text, time and status', async () => {
    const res = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'I still need help' },
        cookies: { support_guest_token: 'guest-token-abc' },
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
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledWith({
      data: {
        ticketId: 'ticket-1',
        senderType: 'GUEST',
        senderId: null,
        message: 'I still need help',
        isRead: false,
      },
      select: { createdAt: true },
    })
    expect(mockPrisma.supportConversation.update).toHaveBeenCalledWith({
      where: { id: 'conv-1' },
      data: expect.objectContaining({ isReadByAdmin: false, lastMessageAt: expect.any(Date) }),
    })
  })

  it('POST reopens a resolved ticket and reports it', async () => {
    mockPrisma.supportConversation.findFirst.mockResolvedValue({ ...baseConversation, status: 'RESOLVED', ticket: { ...baseTicket, status: 'RESOLVED' } })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: 'guest-token-abc' } }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.status).toBe('OPEN')
    expect(json.reopened).toBe(true)
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
      where: { id: 'ticket-1' },
      data: { status: 'OPEN', updatedAt: expect.any(Date) },
    })
  })

  it('POST reopens a closed ticket and reports it', async () => {
    mockPrisma.supportConversation.findFirst.mockResolvedValue({ ...baseConversation, status: 'CLOSED', ticket: { ...baseTicket, status: 'CLOSED' } })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: 'guest-token-abc' } }),
    )
    const json = await res.json()
    expect(json.status).toBe('OPEN')
    expect(json.reopened).toBe(true)
  })

  it('POST does not reopen an open ticket', async () => {
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: 'guest-token-abc' } }),
    )
    const json = await res.json()
    expect(json.status).toBe('OPEN')
    expect(json.reopened).toBe(false)
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
      where: { id: 'ticket-1' },
      data: { status: 'OPEN', updatedAt: expect.any(Date) },
    })
  })

  it('POST marks the conversation unread for staff', async () => {
    await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: 'guest-token-abc' } }),
    )
    const call = mockPrisma.supportConversation.update.mock.calls[0][0]
    expect(call.data.isReadByAdmin).toBe(false)
    expect(call.data.isReadByCustomer).toBe(true)
  })

  it('POST notifies admins once per staff-reply cycle, not when the latest message is from the visitor', async () => {
    mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'GUEST' })
    await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up' }, cookies: { support_guest_token: 'guest-token-abc' } }),
    )
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()

    mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'ADMIN' })
    await POST(
      buildRequest({ method: 'POST', body: { message: 'follow up again' }, cookies: { support_guest_token: 'guest-token-abc' } }),
    )
    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(2)
    const notifCall = mockPrisma.notification.create.mock.calls[0][0].data
    expect(notifCall.type).toBe('SUPPORT_TICKET_REPLIED')
    expect(notifCall.title).toBe('Visitor reply received')
  })

  it('POST redacts passwords, OTPs and card numbers', async () => {
    await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'card 4111111111111111, otp 123456, password=hunter2' },
        cookies: { support_guest_token: 'guest-token-abc' },
      }),
    )
    const createCall = mockPrisma.supportMessage.create.mock.calls[0][0].data
    expect(createCall.message).not.toContain('4111111111111111')
    expect(createCall.message).toContain('[REDACTED_CARD]')
    expect(createCall.message).not.toContain('hunter2')
    expect(createCall.message).toContain('[REDACTED_PASSWORD]')
    expect(createCall.message).toContain('[REDACTED_OTP]')
    expect(redactSensitiveText('card 4111111111111111')).toContain('[REDACTED_CARD]')
    expect(redactSensitiveText('verification code 123456')).toContain('[REDACTED_OTP]')
    expect(redactSensitiveText('password=secret123')).toContain('[REDACTED_PASSWORD]')
  })

  it('POST strips HTML so no HTML can be injected into the thread', async () => {
    await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'hello <img src=x onerror=alert(1)> script' },
        cookies: { support_guest_token: 'guest-token-abc' },
      }),
    )
    const createCall = mockPrisma.supportMessage.create.mock.calls[0][0].data
    expect(createCall.message).not.toContain('<img')
    expect(createCall.message).not.toContain('onerror')
    expect(createCall.message).not.toContain('<script')
    expect(createCall.message).toContain('hello')
  })

  it('POST rejects empty or missing messages', async () => {
    const empty = await POST(buildRequest({ method: 'POST', body: { message: '' }, cookies: { support_guest_token: 'guest-token-abc' } }))
    expect(empty.status).toBe(400)

    const missing = await POST(buildRequest({ method: 'POST', body: {}, cookies: { support_guest_token: 'guest-token-abc' } }))
    expect(missing.status).toBe(400)
  })

  it('POST rejects oversize bodies', async () => {
    const res = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'x'.repeat(5000) },
        headers: { 'content-length': String(5000) },
        cookies: { support_guest_token: 'guest-token-abc' },
      }),
    )
    expect(res.status).toBe(413)
  })

  it('POST enforces the message length limit', async () => {
    const over = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'x'.repeat(MAX_THREAD_MESSAGE_LENGTH + 1) },
        cookies: { support_guest_token: 'guest-token-abc' },
      }),
    )
    expect(over.status).toBe(400)

    const atLimit = await POST(
      buildRequest({
        method: 'POST',
        body: { message: 'x'.repeat(MAX_THREAD_MESSAGE_LENGTH) },
        cookies: { support_guest_token: 'guest-token-abc' },
      }),
    )
    expect(atLimit.status).toBe(201)
  })

  it('POST rejects requests without a guest cookie', async () => {
    const res = await POST(buildRequest({ method: 'POST', body: { message: 'hi' } }))
    expect(res.status).toBe(400)
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
  })

  it('POST rejects conversations belonging to other customers', async () => {
    mockPrisma.supportConversation.findFirst.mockResolvedValue(null)
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'hi' }, cookies: { support_guest_token: 'guest-token-abc' } }),
    )
    expect(res.status).toBe(404)
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
  })

  it('POST rate limit rejects oversubscribed guests', async () => {
    mockCheckRateLimit.mockReturnValue({
      success: false,
      response: NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429 }),
    })
    const res = await POST(
      buildRequest({ method: 'POST', body: { message: 'hi' }, cookies: { support_guest_token: 'guest-token-abc' } }),
    )
    expect(res.status).toBe(429)
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
  })
})
