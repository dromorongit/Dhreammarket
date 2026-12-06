import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'
import { getPrisma } from '@/lib/prisma'
import { MAX_HANDOFFS_PER_DAY, MAX_GLOBAL_HANDOFFS_PER_DAY } from './route'
import { redactSensitiveText } from '@/lib/support-core/redact'

const BASE_URL = 'http://localhost/api/support-core/handoff'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
const mockGetPrisma = getPrisma as any

const mockPrisma = vi.hoisted(() => ({
  supportConversation: {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  supportTicket: {
    count: vi.fn(),
    create: vi.fn(),
  },
  supportMessage: {
    create: vi.fn(),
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
    method: 'POST',
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
}

const baseTicket = {
  id: 'ticket-1',
  subject: 'Help',
  message: 'hi',
  type: 'GENERAL',
  status: 'OPEN',
  priority: 'MEDIUM',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}

describe('app/api/support-core/handoff', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    mockGetPrisma.mockReturnValue(mockPrisma)

    mockPrisma.supportConversation.findFirst.mockResolvedValue(null)
    mockPrisma.supportTicket.count.mockResolvedValue(0)
    mockPrisma.supportTicket.create.mockResolvedValue(baseTicket)
    mockPrisma.supportConversation.create.mockResolvedValue({ id: 'conv-1', conversationRef: 'ref-1' })
    mockPrisma.supportMessage.create.mockResolvedValue({ id: 'msg-1' })
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'super-admin-1' }])
    mockPrisma.user.findUnique.mockResolvedValue({ role: 'ADMIN' })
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
    const res = await POST(
      buildRequest({ body: { message: 'hi' }, headers: { 'cf-connecting-ip': '1.1.1.1' } }),
    )
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('creates a ticket, conversation, message and notifies admins', async () => {
    const res = await POST(
      buildRequest({
        body: { message: 'help me', subject: 'Login issue' },
        headers: { 'cf-connecting-ip': '2.2.2.2' },
      }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.ticket.id).toBe('ticket-1')
    expect(typeof json.conversationRef).toBe('string')
    expect(json.conversationRef.length).toBe(32)
    expect(json.contacts).toEqual({
      email: 'support@dhreamarket.com',
      phones: ['+233 59 652 2239', '+233 27 935 4362'],
      whatsapp: '+44 7869 840464',
    })
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(2)
  })

  it('reuses an open conversation for the same guest instead of duplicating', async () => {
    mockPrisma.supportConversation.findFirst.mockResolvedValue({
      conversationRef: 'existing-ref',
      customerType: 'GUEST',
      ticket: { id: 'ticket-9', subject: 'Existing', status: 'OPEN', type: 'GENERAL', priority: 'MEDIUM', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    })

    const res = await POST(
      buildRequest({ body: { message: 'again' }, headers: { 'cf-connecting-ip': '3.3.3.3' } }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.message).toBe('Conversation already in progress')
    expect(json.conversationRef).toBe('existing-ref')
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()
  })

  it('redacts passwords, OTPs and card numbers before saving', async () => {
    const res = await POST(
      buildRequest({
        body: {
          message: 'My card is 4111111111111111 and OTP 123456 and password=hunter2',
          subject: 'Issue',
        },
        headers: { 'cf-connecting-ip': '4.4.4.4' },
      }),
    )
    expect(res.status).toBe(201)
    const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
    expect(createCall.message).not.toContain('4111111111111111')
    expect(createCall.message).toContain('[REDACTED_CARD]')
    expect(createCall.message).not.toContain('hunter2')
    expect(createCall.message).toContain('[REDACTED_PASSWORD]')
    expect(createCall.message).toContain('[REDACTED_OTP]')

    // The redaction helper itself is pure and directly testable.
    expect(redactSensitiveText('card 4111111111111111')).toContain('[REDACTED_CARD]')
    expect(redactSensitiveText('verification code 123456')).toContain('[REDACTED_OTP]')
    expect(redactSensitiveText('password=secret123')).toContain('[REDACTED_PASSWORD]')
  })

  it('rejects honeypot submissions and caps handoffs per day', async () => {
    const honey = await POST(
      buildRequest({
        body: { message: 'hi', website: 'http://bot.example' },
        headers: { 'cf-connecting-ip': '5.5.5.5' },
      }),
    )
    expect(honey.status).toBe(400)
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()

    mockPrisma.supportTicket.count.mockResolvedValue(MAX_HANDOFFS_PER_DAY)
    const capped = await POST(
      buildRequest({ body: { message: 'hi' }, headers: { 'cf-connecting-ip': '6.6.6.6' } }),
    )
    expect(capped.status).toBe(429)
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
  })

  it('creates the site ticket even when the backend handoff fails', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('backend down')
    }))

    mockPrisma.supportTicket.create.mockResolvedValue({
      id: 'ticket-2',
      subject: 'x',
      message: 'y',
      type: 'GENERAL',
      status: 'OPEN',
      priority: 'MEDIUM',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })

    const res = await POST(
      buildRequest({ body: { message: 'hi' }, headers: { 'cf-connecting-ip': '7.7.7.7' } }),
    )
    expect(res.status).toBe(201)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
  })

  it('ignores spoofed cf-connecting-ip and x-forwarded-for', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })))

    const res = await POST(
      buildRequest({
        body: { message: 'hi' },
        headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' },
      }),
    )
    expect(res.status).toBe(201)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    const [, init] = calls[0] as [string, RequestInit]
    expect(init.headers['X-Forwarded-For']).toBeUndefined()

    vi.unstubAllGlobals()
  })

  it('reports the daily handoff count for both caps and creates one ticket', async () => {
    mockPrisma.supportTicket.count.mockResolvedValue(0)
    const res = await POST(buildRequest({ body: { message: 'hi' } }))
    expect(res.status).toBe(201)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.supportTicket.count).toHaveBeenCalledTimes(2)
  })

  it('enforces the global daily handoff cap as a backstop', async () => {
    mockPrisma.supportTicket.count.mockResolvedValueOnce(MAX_GLOBAL_HANDOFFS_PER_DAY)
    const res = await POST(buildRequest({ body: { message: 'hi' } }))
    expect(res.status).toBe(429)
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
  })
})
