import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'
import { getPrisma } from '@/lib/prisma'
import { MAX_HANDOFFS_PER_DAY, MAX_GLOBAL_HANDOFFS_PER_DAY } from './route'
import { SUPPORT_CONTACTS } from '@/lib/support-core/contacts'
import { redactSensitiveText } from '@/lib/support-core/redact'
import { checkRateLimit } from '@/lib/rate-limit'

class PrismaP2002 extends Error {
  code = 'P2002'
  constructor() {
    super('Unique constraint failed on the guestToken field')
    this.name = 'PrismaClientKnownRequestError'
  }
}

const BASE_URL = 'http://localhost/api/support-core/handoff'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(() => ({ success: true })),
}))
const mockGetPrisma = getPrisma as any
const mockCheckRateLimit = checkRateLimit as any

const mockPrisma = vi.hoisted(() => ({
  supportConversation: {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  supportTicket: {
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    findFirst: vi.fn(),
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
  $transaction: vi.fn(),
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
    mockPrisma.$transaction = vi.fn(async (callback: any) => callback(mockPrisma))

    mockPrisma.supportConversation.findFirst.mockResolvedValue(null)
    mockPrisma.supportTicket.findFirst.mockResolvedValue(null)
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

  it('reuses an open ticket for the same guest instead of duplicating', async () => {
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-9',
      guestToken: 'guest-abc',
      status: 'OPEN',
      conversation: {
        id: 'conv-9',
        conversationRef: 'existing-ref',
      },
    })

    const res = await POST(
      buildRequest({ body: { message: 'again' }, headers: { 'cf-connecting-ip': '3.3.3.3' } }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.message).toBe('Support ticket reused')
    expect(json.reopened).toBe(false)
    expect(json.conversationRef).toBe('existing-ref')
    // Reuse marks the ticket unread without changing its status (no OPEN/IN_PROGRESS downgrade).
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
      where: { id: 'ticket-9' },
      data: { isReadByAdmin: false, updatedAt: expect.any(Date) },
    })
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: expect.any(String) }),
    )
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledWith({
      data: { ticketId: 'ticket-9', senderType: 'GUEST', senderId: null, message: 'again', isRead: false },
    })
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(2)
  })

  it('creates a new ticket with a fresh token for a RESOLVED ticket instead of reusing it', async () => {
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-resolved',
      guestToken: 'guest-def',
      status: 'RESOLVED',
      conversation: { id: 'conv-resolved', conversationRef: 'ref-resolved' },
    })

    const res = await POST(
      buildRequest({ body: { message: 'still need help' }, headers: { 'cf-connecting-ip': '8.8.8.8' } }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.message).toBe('Support handoff created successfully')
    expect(json.reopened).toBeUndefined()
    expect(json.contacts).toEqual(SUPPORT_CONTACTS)
    // A fresh guest token is issued; the resolved ticket is never reused.
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.supportTicket.create.mock.calls[0][0].data.guestToken).not.toBe('guest-def')
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledWith({
      data: {
        ticketId: expect.any(String),
        senderType: 'GUEST',
        senderId: null,
        message: 'still need help',
        isRead: false,
      },
    })
    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(2)
  })

  it('creates a new ticket with a fresh token for a CLOSED ticket instead of reusing it', async () => {
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-closed',
      guestToken: 'guest-ghi',
      status: 'CLOSED',
      conversation: { id: 'conv-closed', conversationRef: 'ref-closed' },
    })

    const res = await POST(
      buildRequest({ body: { message: 'reopen please' }, headers: { 'cf-connecting-ip': '9.9.9.9' } }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.message).toBe('Support handoff created successfully')
    expect(json.reopened).toBeUndefined()
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.supportTicket.create.mock.calls[0][0].data.guestToken).not.toBe('guest-ghi')
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(2)
  })

  it('creates one ticket for a new guest with no existing ticket', async () => {
    const res = await POST(
      buildRequest({ body: { message: 'first time', subject: 'New issue' }, headers: { 'cf-connecting-ip': '10.10.10.10' } }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.reopened).toBeUndefined()
    expect(mockPrisma.supportTicket.findFirst).toHaveBeenCalledWith({
      where: { guestToken: expect.any(String) },
      include: { conversation: true },
    })
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(2)
  })

  it('falls back to reuse when a concurrent create hits P2002 on guestToken', async () => {
    mockPrisma.supportTicket.findFirst.mockResolvedValueOnce(null)
    mockPrisma.supportTicket.create.mockRejectedValue(new PrismaP2002())
    mockPrisma.supportTicket.findFirst.mockResolvedValueOnce({
      id: 'ticket-concurrent',
      guestToken: 'guest-jkl',
      status: 'OPEN',
      conversation: { id: 'conv-concurrent', conversationRef: 'ref-concurrent' },
    })

    const res = await POST(
      buildRequest({ body: { message: 'racing' }, headers: { 'cf-connecting-ip': '11.11.11.11' } }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.message).toBe('Support ticket reused')
    expect(json.reopened).toBe(false)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    // Reuse after P2002 marks the ticket unread without changing its status.
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
      where: { id: 'ticket-concurrent' },
      data: { isReadByAdmin: false, updatedAt: expect.any(Date) },
    })
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: expect.any(String) }),
    )
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledWith({
      data: { ticketId: 'ticket-concurrent', senderType: 'GUEST', senderId: null, message: 'racing', isRead: false },
    })
  })

  it('leaves no ticket when a write fails midway through the transaction', async () => {
    mockPrisma.supportMessage.create.mockRejectedValueOnce(new Error('write failed'))

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await POST(
      buildRequest({ body: { message: 'hi' }, headers: { 'cf-connecting-ip': '7.7.7.7' } }),
    )
    expect(res.status).toBe(502)
    // Transaction aborted: post-commit side effects must not run.
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.update).not.toHaveBeenCalled()
    // The create attempt was made and rolled back by the aborted transaction.
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    errorSpy.mockRestore()
  })

  it('maps unexpected errors to a logged 502 with a request id', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockPrisma.supportTicket.findFirst.mockRejectedValue(new Error('connection lost'))

    const res = await POST(
      buildRequest({ body: { message: 'hi' }, headers: { 'cf-connecting-ip': '12.12.12.12' } }),
    )
    expect(res.status).toBe(502)
    const json = await res.json()
    expect(json.error).toBe('Unable to process support request. Please try again later.')
    expect(typeof json.requestId).toBe('string')
    expect(json.requestId.length).toBe(16)
    expect(errorSpy).toHaveBeenCalled()
    const logged = String(errorSpy.mock.calls[0][0])
    expect(logged).toContain(json.requestId)
    expect(logged).toContain('Error')
    errorSpy.mockRestore()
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

  it('makes no backend call when creating the site ticket', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => {
        throw new Error('backend must not be called')
      })

    const res = await POST(
      buildRequest({ body: { message: 'hi' }, headers: { 'cf-connecting-ip': '7.7.7.7' } }),
    )
    expect(res.status).toBe(201)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('ignores spoofed cf-connecting-ip and x-forwarded-for and makes no backend call', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => {
        throw new Error('backend must not be called')
      })

    const res = await POST(
      buildRequest({
        body: { message: 'hi' },
        headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' },
      }),
    )
    expect(res.status).toBe(201)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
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

  it('refuses the 11th new ticket from one IP even with a new guest cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    const results = [...Array(10).fill({ success: true }), { success: false }]
    mockCheckRateLimit.mockImplementation((key: string) => {
      if (key.includes('support-core')) return { success: true }
      return results.shift()!
    })

    for (let i = 0; i < 10; i++) {
      const res = await POST(
        buildRequest({ body: { message: `ticket ${i}` }, headers: { 'x-real-ip': '1.1.1.1' } }),
      )
      expect(res.status).toBe(201)
    }
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(10)

    const res = await POST(
      buildRequest({ body: { message: 'eleventh' }, headers: { 'x-real-ip': '1.1.1.1' } }),
    )
    expect(res.status).toBe(429)
    expect(await res.json()).toEqual({ error: 'Too many requests. Please try again later.' })
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(10)
  })

  it('leaves another IP unaffected when one IP is capped', async () => {
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    mockCheckRateLimit.mockImplementation((key: string) => {
      if (key.includes('support-core')) return { success: true }
      return { success: !key.includes('1.1.1.1') }
    })

    const blocked = await POST(
      buildRequest({ body: { message: 'hi' }, headers: { 'x-real-ip': '1.1.1.1' } }),
    )
    expect(blocked.status).toBe(429)

    const res = await POST(
      buildRequest({ body: { message: 'hi' }, headers: { 'x-real-ip': '2.2.2.2' } }),
    )
    expect(res.status).toBe(201)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
  })

  it('does not count a ticket reuse against the IP cap', async () => {
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-9',
      guestToken: 'guest-abc',
      status: 'OPEN',
      conversation: { id: 'conv-9', conversationRef: 'existing-ref' },
    })
    mockCheckRateLimit.mockImplementation((key: string) => ({ success: key.includes('support-core') }))

    const res = await POST(
      buildRequest({ body: { message: 'again' }, headers: { 'x-real-ip': '3.3.3.3' } }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.message).toBe('Support ticket reused')
    expect(json.reopened).toBe(false)
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
    expect(mockCheckRateLimit.mock.calls.map(([key]) => key)).not.toContain('3.3.3.3:handoff:ip-daily')
  })

  it('does not cap when the IP is null (no trusted x-real-ip)', async () => {
    mockCheckRateLimit.mockImplementation((key: string) => ({ success: !key.includes('handoff:ip-daily') }))

    const res = await POST(buildRequest({ body: { message: 'hi' }, headers: {} }))
    expect(res.status).toBe(201)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    expect(mockCheckRateLimit.mock.calls.map(([key]) => key)).not.toContain('undefined:handoff:ip-daily')
    expect(mockCheckRateLimit.mock.calls.map(([key]) => key)).not.toContain('null:handoff:ip-daily')
  })
})
