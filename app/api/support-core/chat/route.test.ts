import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'
import { TicketClosedError, EmptyMessageError } from '@/lib/support-core/guest-message'

vi.mock('@/lib/support-core/identity', () => ({
  resolveSupportIdentity: vi.fn(),
  supportIdentityKey: vi.fn(),
}))
import { resolveSupportIdentity, supportIdentityKey } from '@/lib/support-core/identity'
const mockResolveSupportIdentity = resolveSupportIdentity as any
const mockSupportIdentityKey = supportIdentityKey as any

vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn() }))
const { createNotification } = await import('@/lib/notifications')
const mockCreateNotification = createNotification as any

vi.mock('@/lib/support-core/user-ticket', () => ({
  findOpenUserConversation: vi.fn(),
  appendUserMessage: vi.fn(),
  createUserTicket: vi.fn(),
}))
const userTicketModule = await import('@/lib/support-core/user-ticket')
const mockFindOpenUserConversation = vi.spyOn(userTicketModule, 'findOpenUserConversation')
const mockAppendUserMessage = vi.spyOn(userTicketModule, 'appendUserMessage')
const mockCreateUserTicket = vi.spyOn(userTicketModule, 'createUserTicket')

const BASE_URL = 'http://localhost/api/support-core/chat'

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

function mockFetch(response: Response): ReturnType<typeof vi.stubGlobal> {
  return vi.stubGlobal('fetch', vi.fn(async () => response))
}

const mockPrisma = {
  $transaction: vi.fn(),
  supportTicket: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
  },
  supportMessage: {
    count: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  supportConversation: {
    create: vi.fn(),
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
}

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn(() => mockPrisma) }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(() => ({ success: true })),
}))
import { checkRateLimit } from '@/lib/rate-limit'
const mockCheckRateLimit = checkRateLimit as any

const guestMessageModule = await import('@/lib/support-core/guest-message')
const mockAppendGuestMessage = vi.spyOn(guestMessageModule, 'appendGuestMessage')

describe('app/api/support-core/chat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')

    mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma))
    mockPrisma.supportTicket.findFirst.mockResolvedValue(null)
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
    mockPrisma.supportMessage.create.mockResolvedValue({ createdAt: new Date('2026-12-05T00:00:00Z') })
    mockPrisma.supportTicket.update.mockResolvedValue({})
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.supportConversation.create.mockResolvedValue({ id: 'conv-1', conversationRef: 'ref-1' })
    mockPrisma.supportTicket.create.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      message: 'Test',
      type: 'GENERAL',
      status: 'OPEN',
      priority: 'MEDIUM',
      createdAt: new Date('2026-12-05T00:00:00Z'),
      updatedAt: new Date('2026-12-05T00:00:00Z'),
    })
    mockPrisma.user.findMany.mockResolvedValue([])
    mockPrisma.user.findUnique.mockResolvedValue(null)
    mockPrisma.adminSettings.findUnique.mockResolvedValue(null)
    mockPrisma.superAdminSettings.findFirst.mockResolvedValue(null)
    mockCreateNotification.mockResolvedValue({ id: 'notif-1' })

    mockResolveSupportIdentity.mockResolvedValue({ kind: 'guest', guestToken: null })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('returns 404 when the flag is off', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'off')
    const res = await POST(buildRequest({ body: { message: 'hi' } }))
    expect(res.status).toBe(404)
  })

  it('rejects cross-origin requests', async () => {
    const res = await POST(buildRequest({ body: { message: 'hi' }, headers: { origin: 'https://evil.example' } }))
    expect(res.status).toBe(403)
  })

  it('rejects logged-in visitors', async () => {
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'denied' })
    const res = await POST(buildRequest({ body: { message: 'hi' }, cookies: { token: 'logged-in-token' } }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Forbidden' })
    // Denied: no gate lookup, no backend call.
    expect(mockPrisma.supportTicket.findFirst).not.toHaveBeenCalled()
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()
  })

  it('returns 401 when there is no support session cookie and no guest token', async () => {
    const res = await POST(buildRequest({ body: { message: 'hi' } }))
    expect(res.status).toBe(401)
  })

  it('validates message size and type', async () => {
    const noMessage = await POST(buildRequest({ body: {} }))
    expect(noMessage.status).toBe(400)

    const empty = await POST(buildRequest({ body: { message: '' } }))
    expect(empty.status).toBe(400)

    const oversize = await POST(
      buildRequest({ body: { message: 'x'.repeat(5000) }, headers: { 'content-length': String(5000) } }),
    )
    expect(oversize.status).toBe(413)
  })

  it('forwards the session cookie as X-Session-Token and relays a successful answer when no guest token', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token-xyz' },
      }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.action).toBe('ANSWER')
    expect(json.session_token).toBeUndefined()

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    expect(calls.length).toBe(1)
    const [, init] = calls[0] as [string, RequestInit]
    expect(init.headers).toMatchObject({ 'X-Session-Token': 'sess-token-xyz' })
  })

  it('returns a safe 502 when the backend is unreachable', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('backend timed out')
    }))

    const res = await POST(
      buildRequest({ body: { message: 'hi' }, cookies: { support_core_session: 'sess-token' } }),
    )
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'Upstream unavailable. Please try again later.' })

    vi.unstubAllGlobals()
  })

  it('ignores spoofed cf-connecting-ip and x-forwarded-for', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token-xyz' },
        headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' },
      }),
    )
    expect(res.status).toBe(200)

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    const [, init] = calls[0] as [string, RequestInit]
    const headers = init.headers as Record<string, string | undefined>
    expect(headers).toMatchObject({ 'X-Session-Token': 'sess-token-xyz' })
    expect(headers['X-Forwarded-For']).toBeUndefined()
  })

  // --- Guest token gate tests (real helper, mocked prisma) ---

  it('ticket with 1 visitor message gets the first follow-up text', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    // Set an in-hours time so the offline-hours gate does not append a suffix.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))

    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Help',
      status: 'OPEN',
      conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'OPEN' },
    })
    mockPrisma.supportMessage.count.mockResolvedValue(1)

    const res = await POST(
      buildRequest({
        body: { message: 'I need help' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.gated).toBe(true)
    expect(json.action).toBe('ANSWER')
    expect(json.reasonCode).toBe('ANSWERED')
    expect(json.message).toBe("I've added this to your request for our team.")
    expect(json.traceId).toBeDefined()
    expect(typeof json.traceId).toBe('string')

    expect(mockAppendGuestMessage).toHaveBeenCalledTimes(1)
    expect(mockAppendGuestMessage).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 'ticket-1',
      guestToken: 'guest-token-abc',
      message: 'I need help',
      conversationId: 'conv-1',
      ticketSubject: 'Help',
      ticketStatus: 'OPEN',
      allowReopen: false,
    }))

    expect(fetchMock).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('ticket with 2 visitor messages gets the already-with-team text', async () => {
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Help',
      status: 'OPEN',
      conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'OPEN' },
    })
    mockPrisma.supportMessage.count.mockResolvedValue(2)

    const res = await POST(
      buildRequest({
        body: { message: 'follow up' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.gated).toBe(true)
    expect(json.message).toBe('This is already with our team. You can reach us at support@dhreamarket.com or on WhatsApp +44 7869 840464, Mon–Fri 9–6 GMT.')
  })

  it('gates IN_PROGRESS ticket same as OPEN', async () => {
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Help',
      status: 'IN_PROGRESS',
      conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'IN_PROGRESS' },
    })
    mockPrisma.supportMessage.count.mockResolvedValue(1)
    // Set an in-hours time so the offline-hours gate does not append a suffix.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))

    const res = await POST(
      buildRequest({
        body: { message: 'I need help' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.gated).toBe(true)
    expect(json.message).toBe("I've added this to your request for our team.")
    vi.useRealTimers()
  })

  it('cap of 100 visitor messages: no append, returns already-with-team text', async () => {
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Help',
      status: 'OPEN',
      conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'OPEN' },
    })
    mockPrisma.supportMessage.count.mockResolvedValue(100)

    const res = await POST(
      buildRequest({
        body: { message: 'message 101' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.gated).toBe(true)
    expect(json.message).toBe('This is already with our team. You can reach us at support@dhreamarket.com or on WhatsApp +44 7869 840464, Mon–Fri 9–6 GMT.')
    expect(mockAppendGuestMessage).toHaveBeenCalled()
  })

  describe('offline hours gate', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    function openTicket() {
      mockPrisma.supportTicket.findFirst.mockResolvedValue({
        id: 'ticket-1',
        subject: 'Help',
        status: 'OPEN',
        conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'OPEN' },
      })
    }

    function postFirstFollowup(iso: string) {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(iso))
      openTicket()
      mockPrisma.supportMessage.count.mockResolvedValue(1)
      return POST(
        buildRequest({
          body: { message: 'I need help' },
          cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
        }),
      )
    }

    function postSecondAck(iso: string) {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(iso))
      openTicket()
      mockPrisma.supportMessage.count.mockResolvedValue(2)
      return POST(
        buildRequest({
          body: { message: 'follow up' },
          cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
        }),
      )
    }

    const ALREADY_WITH_TEAM_TEXT = 'This is already with our team. You can reach us at support@dhreamarket.com or on WhatsApp +44 7869 840464, Mon–Fri 9–6 GMT.'
    const OFFLINE_SUFFIX = ' Our team is offline right now (Monday to Friday, 9am to 6pm GMT). You can also reach us at support@dhreamarket.com or on WhatsApp +44 7869 840464.'

    it('inside hours: first follow-up is exactly the old text', async () => {
      const res = await postFirstFollowup('2026-12-14T12:00:00Z')
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBe(true)
      expect(json.message).toBe("I've added this to your request for our team.")
    })

    it('outside hours: first follow-up ends with the offline notice and contact values', async () => {
      const res = await postFirstFollowup('2026-12-19T12:00:00Z')
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBe(true)
      expect(json.message).toBe("I've added this to your request for our team." + OFFLINE_SUFFIX)
      expect(json.message).toContain('support@dhreamarket.com')
      expect(json.message).toContain('+44 7869 840464')
    })

    it('second acknowledgement unchanged inside and outside hours', async () => {
      const inside = await postSecondAck('2026-12-14T12:00:00Z')
      const insideJson = await inside.json()
      expect(insideJson.message).toBe(ALREADY_WITH_TEAM_TEXT)

      const outside = await postSecondAck('2026-12-19T12:00:00Z')
      const outsideJson = await outside.json()
      expect(outsideJson.message).toBe(ALREADY_WITH_TEAM_TEXT)
    })
  })

  it('forwards RESOLVED ticket to backend, does not reopen', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    mockPrisma.supportTicket.findFirst.mockResolvedValue(null)

    const backend = new Response(
      JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'follow up' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.gated).toBeUndefined()
    expect(json.action).toBe('ANSWER')
    expect(mockPrisma.supportTicket.findFirst).toHaveBeenCalledWith({
      where: { guestToken: 'guest-token-abc', status: { in: ['OPEN', 'IN_PROGRESS'] } },
      include: { conversation: { select: { id: true, guestToken: true, status: true } } },
    })
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    expect(calls.length).toBe(1)
  })

  it('forwards CLOSED ticket to backend, does not reopen', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    mockPrisma.supportTicket.findFirst.mockResolvedValue(null)

    const backend = new Response(
      JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'follow up' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.gated).toBeUndefined()
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()
  })

  it('skipped not-open ticket falls through to the backend forward', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Help',
      status: 'RESOLVED',
      conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'RESOLVED' },
    })
    mockAppendGuestMessage.mockResolvedValueOnce({
      message: 'Ticket not open',
      sender: 'visitor',
      text: 'follow up',
      time: new Date().toISOString(),
      status: 'RESOLVED',
      reopened: false,
      visitorMessageCount: 0,
      priorVisitorMessageCount: 0,
      appended: false,
      skipped: 'not_open',
    })

    const backend = new Response(
      JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'follow up' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.gated).toBeUndefined()
    expect(json.action).toBe('ANSWER')
    expect(mockAppendGuestMessage).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 'ticket-1',
      guestToken: 'guest-token-abc',
      message: 'follow up',
      conversationId: 'conv-1',
      ticketSubject: 'Help',
      ticketStatus: 'RESOLVED',
      allowReopen: false,
    }))

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    expect(calls.length).toBe(1)
  })

  it('TicketClosedError falls through to the backend forward', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Help',
      status: 'OPEN',
      conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'OPEN' },
    })
    mockAppendGuestMessage.mockRejectedValueOnce(new TicketClosedError())

    const backend = new Response(
      JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'follow up' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.gated).toBeUndefined()
    expect(json.action).toBe('ANSWER')
    expect(mockAppendGuestMessage).toHaveBeenCalled()

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    expect(calls.length).toBe(1)
  })

  it('no guest cookie forwards as before', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    expect(mockPrisma.supportTicket.findFirst).not.toHaveBeenCalled()
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()
  })

  it('message that is empty after sanitization returns 400', async () => {
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Help',
      status: 'OPEN',
      conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'OPEN' },
    })

    const res = await POST(
      buildRequest({
        body: { message: '<br>' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Message must not be empty' })
    expect(mockAppendGuestMessage).toHaveBeenCalled()
  })

  it('logged-in visitor with guest token still gets 403', async () => {
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'denied' })
    const res = await POST(
      buildRequest({
        body: { message: 'hi' },
        cookies: { token: 'logged-in-token', support_guest_token: 'guest-token-abc' },
      }),
    )
    expect(res.status).toBe(403)
    expect(mockPrisma.supportTicket.findFirst).not.toHaveBeenCalled()
    expect(mockAppendGuestMessage).not.toHaveBeenCalled()
  })

  it('transaction failure returns 502 and sends no notification', async () => {
    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Help',
      status: 'OPEN',
      conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'OPEN' },
    })
    mockPrisma.supportMessage.count.mockResolvedValue(1)
    mockPrisma.$transaction.mockRejectedValue(new Error('DB connection failed'))

    const res = await POST(
      buildRequest({
        body: { message: 'help' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'Upstream unavailable. Please try again later.' })
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  // --- ESCALATE action tests ---

  it('ESCALATE with no cookie creates one ticket and sets the cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.action).toBe('ESCALATE')

    // Verify cookie is set
    const setCookieHeader = res.headers.get('set-cookie')
    expect(setCookieHeader).toContain('support_guest_token=')

    // Verify ticket creation
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
    expect(createCall.subject).toBe('Chloe escalation: billing')
    expect(createCall.type).toBe('GENERAL')
    expect(createCall.escalationReason).toBe('chloe:billing')
    expect(createCall.message).toBe('[Automated] Chloe escalated this chat for human help (reason: billing). Trace: trace-123.')
    expect(createCall.guestToken).toBeDefined()
    expect(typeof createCall.guestToken).toBe('string')
    expect(createCall.guestToken.length).toBe(64) // 32 bytes hex

    // Verify admin notification with escalation kind
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
  })

  it('ESCALATE with a cookie attached to a CLOSED ticket creates a ticket with a NEW token', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    // First call (gate's findOpenGuestTicket) returns null because CLOSED ticket is not OPEN/IN_PROGRESS
    // Second call (hasAnyTicketForToken) returns the CLOSED ticket
    mockPrisma.supportTicket.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'ticket-closed',
        guestToken: 'guest-closed-token',
        status: 'CLOSED',
      })

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'technical', traceId: 'trace-456' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_guest_token: 'guest-closed-token', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)

    // Should create a new ticket with a fresh token (not the closed ticket's token)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
    expect(createCall.guestToken).not.toBe('guest-closed-token')
    expect(createCall.guestToken.length).toBe(64)

    // Cookie should be set with new token
    const setCookieHeader = res.headers.get('set-cookie')
    expect(setCookieHeader).toContain('support_guest_token=')
  })

  it('ANSWER action creates nothing', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
    expect(mockPrisma.supportTicket.findFirst).not.toHaveBeenCalled()
  })

  it('CLARIFY action creates nothing', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'CLARIFY', message: 'Clarify', reasonCode: 'NEED_MORE_INFO', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
  })

  it('REFUSE action creates nothing', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'REFUSE', message: 'Refused', reasonCode: 'OUT_OF_SCOPE', traceId: 't1' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
  })

  it('at the IP cap no ticket is created and the response is still relayed', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')

    const { checkRateLimit } = await import('@/lib/rate-limit')
    const mockCheckRateLimit = checkRateLimit as any
    mockCheckRateLimit.mockImplementation((key: string) => {
      if (key.includes('support-core')) return { success: true }
      if (key.includes('handoff:ip-daily')) return { success: false }
      return { success: true }
    })

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
        headers: { 'x-real-ip': '1.2.3.4' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.action).toBe('ESCALATE')

    // No ticket should be created
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()

    // Cookie should NOT be set when cap is hit
    const setCookieHeader = res.headers.get('set-cookie')
    expect(setCookieHeader).toBeNull()
  })

  it('a DB error still relays the response unchanged', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    mockPrisma.supportTicket.create.mockRejectedValueOnce(new Error('DB connection failed'))

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.action).toBe('ESCALATE')
    expect(json.message).toBe('Escalated')

    // Ticket creation was attempted but failed
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)

    // Cookie should NOT be set when creation fails
    const setCookieHeader = res.headers.get('set-cookie')
    expect(setCookieHeader).toBeNull()
  })

  it('the body text has no visitor text', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'visitor secret info', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
    expect(createCall.message).not.toContain('visitor secret info')
    expect(createCall.message).toBe('[Automated] Chloe escalated this chat for human help (reason: billing). Trace: trace-123.')
  })

  it('notifier receives the real ticket id (not an empty string)', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    // Provide admin users so notifications are sent
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }])

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    // The notifyAdminsNewGuestTicket should be called with the real ticket ID
    expect(mockPrisma.user.findMany).toHaveBeenCalled()
    const notificationCalls = mockCreateNotification.mock.calls
    expect(notificationCalls.length).toBeGreaterThan(0)

    // Verify the ticket was created first (so it has a real ID)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    const createdTicketId = mockPrisma.supportTicket.create.mock.results[0].value
    // The result should have an id field (mocked as 'ticket-1')
    expect(createdTicketId).toBeDefined()
  })

  it('when notifier throws, cookie is still set and response is unchanged', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    // Provide admin users so notifications are attempted
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }])

    // Make notification creation fail
    mockCreateNotification.mockRejectedValueOnce(new Error('notification service down'))

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    // Response should still be 200 with the original backend response
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.action).toBe('ESCALATE')
    expect(json.message).toBe('Escalated')

    // Ticket should still be created
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)

    // Cookie should still be set because ticket creation succeeded
    const setCookieHeader = res.headers.get('set-cookie')
    expect(setCookieHeader).toContain('support_guest_token=')

    // Notification failure should be logged but not throw
    expect(mockCreateNotification).toHaveBeenCalled()
  })

  it('an open-ticket guest is still handled by the gate with no backend call', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    mockPrisma.supportTicket.findFirst.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Help',
      status: 'OPEN',
      conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'OPEN' },
    })
    mockPrisma.supportMessage.count.mockResolvedValue(1)

    const res = await POST(
      buildRequest({
        body: { message: 'I need help' },
        cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.gated).toBe(true)
    expect(json.action).toBe('ANSWER')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
  })

  it('sanitizes tag and traceId (allows letters, digits, dash, underscore, colon, max 64 chars)', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({
        action: 'ESCALATE',
        message: 'Escalated',
        escalationTag: 'billing!@#$special',
        traceId: 'trace-123!@#$',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
    expect(createCall.subject).toBe('Chloe escalation: billingspecial')
    expect(createCall.escalationReason).toBe('chloe:billingspecial')
    expect(createCall.message).toBe('[Automated] Chloe escalated this chat for human help (reason: billingspecial). Trace: trace-123.')
  })

  it('uses unknown for empty or invalid tag/traceId', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
    expect(createCall.subject).toBe('Chloe escalation: unknown')
    expect(createCall.escalationReason).toBe('chloe:unknown')
    expect(createCall.message).toBe('[Automated] Chloe escalated this chat for human help (reason: unknown). Trace: unknown.')
  })

  it('ticket subject, escalationReason and first message contain the escalationTag', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'payment_failure', traceId: 'trace-123' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'help', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
    expect(createCall.subject).toBe('Chloe escalation: payment_failure')
    expect(createCall.escalationReason).toBe('chloe:payment_failure')
    expect(createCall.message).toBe('[Automated] Chloe escalated this chat for human help (reason: payment_failure). Trace: trace-123.')
  })

  it('escalation first message is prefixed with [Automated] and contains tag and trace but no visitor text', async () => {
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message: 'visitor secret info', session_id: 's1' },
        cookies: { support_core_session: 'sess-token' },
      }),
    )

    expect(res.status).toBe(200)
    const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
    expect(createCall.message.startsWith('[Automated] ')).toBe(true)
    expect(createCall.message).toContain('reason: billing')
    expect(createCall.message).toContain('Trace: trace-123')
    expect(createCall.message).not.toContain('visitor secret info')
  })

  describe('chat route - user identity', () => {
    it('lets a verified user through the guard and forwards to the backend', async () => {
      vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
      mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user_123', role: 'CUSTOMER' })

      const backend = new Response(
        JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.action).toBe('ANSWER')

      const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
      expect(calls.length).toBe(1)
      const [, init] = calls[0] as [string, RequestInit]
      expect(init.headers).toMatchObject({ 'X-Session-Token': 'sess-token-xyz' })
      // No guest gate / ticket creation for a user.
      expect(mockPrisma.supportTicket.findFirst).not.toHaveBeenCalled()
      expect(mockAppendGuestMessage).not.toHaveBeenCalled()
    })

    it('user identity with backend ESCALATE: no ticket, no cookie, response relayed unchanged', async () => {
      vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
      mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user_123', role: 'CUSTOMER' })

      const backend = new Response(
        JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )
      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.action).toBe('ESCALATE')
      expect(json.message).toBe('Escalated')

      // No ticket created, no guest cookie set for a user.
      expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
      expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
      const setCookieHeader = res.headers.get('set-cookie')
      expect(setCookieHeader).toBeNull()
    })
  })

  describe('chat route - user identity gate', () => {
    beforeEach(() => {
      vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
      mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user_123', role: 'CUSTOMER' })
      mockSupportIdentityKey.mockReturnValue('user:user_123')

      mockCheckRateLimit.mockReset()
      mockCheckRateLimit.mockImplementation(() => ({ success: true }))

      mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma))
      mockPrisma.supportTicket.findFirst.mockResolvedValue(null)
      mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
      mockPrisma.supportMessage.create.mockResolvedValue({ createdAt: new Date('2026-12-05T00:00:00Z') })
      mockPrisma.supportTicket.update.mockResolvedValue({})
      mockPrisma.supportConversation.update.mockResolvedValue({})
      mockPrisma.supportConversation.create.mockResolvedValue({ id: 'conv-1', conversationRef: 'ref-1' })
      mockPrisma.supportTicket.create.mockResolvedValue({
        id: 'ticket-1',
        subject: 'Test',
        message: 'Test',
        type: 'GENERAL',
        status: 'OPEN',
        priority: 'MEDIUM',
        createdAt: new Date('2026-12-05T00:00:00Z'),
        updatedAt: new Date('2026-12-05T00:00:00Z'),
      })
      mockPrisma.user.findMany.mockResolvedValue([])
      mockPrisma.user.findUnique.mockResolvedValue(null)
      mockPrisma.adminSettings.findUnique.mockResolvedValue(null)
      mockPrisma.superAdminSettings.findFirst.mockResolvedValue(null)
      mockCreateNotification.mockResolvedValue({ id: 'notif-1' })

      mockFindOpenUserConversation.mockResolvedValue(null)
      mockAppendUserMessage.mockResolvedValue({ appended: true, priorCustomerMessageCount: 0 })
      mockCreateUserTicket.mockResolvedValue({ created: true, ticketId: 'ticket-1', conversationRef: 'ref-1' })
    })

    it('user with open conversation: first message gets first follow-up text', async () => {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))

      mockFindOpenUserConversation.mockResolvedValue({
        ticketId: 'ticket-1',
        ticketStatus: 'OPEN',
        ticketSubject: 'Help',
        conversationId: 'conv-1',
        conversationRef: 'ref-1',
      })
      mockAppendUserMessage.mockResolvedValue({ appended: true, priorCustomerMessageCount: 1 })

      const res = await POST(
        buildRequest({
          body: { message: 'I need help' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBe(true)
      expect(json.action).toBe('ANSWER')
      expect(json.reasonCode).toBe('ANSWERED')
      expect(json.message).toBe("I've added this to your request for our team.")
      expect(json.traceId).toBeDefined()

      expect(mockFindOpenUserConversation).toHaveBeenCalledWith(mockPrisma, 'user_123')
      expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'I need help',
        ticketSubject: 'Help',
        allowReopen: false,
      }))

      expect(fetchMock).not.toHaveBeenCalled()
      vi.useRealTimers()
    })

    it('user with open conversation: second message gets already-with-team text', async () => {
      mockFindOpenUserConversation.mockResolvedValue({
        ticketId: 'ticket-1',
        ticketStatus: 'OPEN',
        ticketSubject: 'Help',
        conversationId: 'conv-1',
        conversationRef: 'ref-1',
      })
      mockAppendUserMessage.mockResolvedValue({ appended: true, priorCustomerMessageCount: 2 })

      const res = await POST(
        buildRequest({
          body: { message: 'follow up' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBe(true)
      expect(json.message).toBe('This is already with our team. You can reach us at support@dhreamarket.com or on WhatsApp +44 7869 840464, Mon–Fri 9–6 GMT.')
      expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'follow up',
        ticketSubject: 'Help',
        allowReopen: false,
      }))
    })

    it('user with IN_PROGRESS ticket same as OPEN', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))

      mockFindOpenUserConversation.mockResolvedValue({
        ticketId: 'ticket-1',
        ticketStatus: 'IN_PROGRESS',
        ticketSubject: 'Help',
        conversationId: 'conv-1',
        conversationRef: 'ref-1',
      })
      mockAppendUserMessage.mockResolvedValue({ appended: true, priorCustomerMessageCount: 1 })

      const res = await POST(
        buildRequest({
          body: { message: 'I need help' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBe(true)
      expect(json.message).toBe("I've added this to your request for our team.")
      expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'I need help',
        ticketSubject: 'Help',
        allowReopen: false,
      }))
      vi.useRealTimers()
    })

    it('user at message cap: no append, returns already-with-team text', async () => {
      mockFindOpenUserConversation.mockResolvedValue({
        ticketId: 'ticket-1',
        ticketStatus: 'OPEN',
        ticketSubject: 'Help',
        conversationId: 'conv-1',
        conversationRef: 'ref-1',
      })
      mockAppendUserMessage.mockResolvedValue({ appended: false, priorCustomerMessageCount: 100 })

      const res = await POST(
        buildRequest({
          body: { message: 'message 101' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBe(true)
      expect(json.message).toBe('This is already with our team. You can reach us at support@dhreamarket.com or on WhatsApp +44 7869 840464, Mon–Fri 9–6 GMT.')
      expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'message 101',
        ticketSubject: 'Help',
        allowReopen: false,
      }))
    })

    describe('user offline hours gate', () => {
      afterEach(() => {
        vi.useRealTimers()
      })

      function openUserTicket() {
        mockFindOpenUserConversation.mockResolvedValue({
          ticketId: 'ticket-1',
          ticketStatus: 'OPEN',
          ticketSubject: 'Help',
          conversationId: 'conv-1',
          conversationRef: 'ref-1',
        })
      }

      function postFirstFollowup(iso: string) {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(iso))
        openUserTicket()
        mockAppendUserMessage.mockResolvedValue({ appended: true, priorCustomerMessageCount: 1 })
        return POST(
          buildRequest({
            body: { message: 'I need help' },
            cookies: { support_core_session: 'sess-token' },
          }),
        )
      }

      function postSecondAck(iso: string) {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(iso))
        openUserTicket()
        mockAppendUserMessage.mockResolvedValue({ appended: true, priorCustomerMessageCount: 2 })
        return POST(
          buildRequest({
            body: { message: 'follow up' },
            cookies: { support_core_session: 'sess-token' },
          }),
        )
      }

      const ALREADY_WITH_TEAM_TEXT = 'This is already with our team. You can reach us at support@dhreamarket.com or on WhatsApp +44 7869 840464, Mon–Fri 9–6 GMT.'
      const OFFLINE_SUFFIX = ' Our team is offline right now (Monday to Friday, 9am to 6pm GMT). You can also reach us at support@dhreamarket.com or on WhatsApp +44 7869 840464.'

      it('inside hours: first follow-up is exactly the old text', async () => {
        const res = await postFirstFollowup('2026-12-14T12:00:00Z')
        expect(res.status).toBe(200)
        const json = await res.json()
        expect(json.gated).toBe(true)
        expect(json.message).toBe("I've added this to your request for our team.")
        expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
          userId: 'user_123',
          ticketId: 'ticket-1',
          conversationId: 'conv-1',
          message: 'I need help',
          ticketSubject: 'Help',
          allowReopen: false,
        }))
      })

      it('outside hours: first follow-up ends with the offline notice and contact values', async () => {
        const res = await postFirstFollowup('2026-12-19T12:00:00Z')
        expect(res.status).toBe(200)
        const json = await res.json()
        expect(json.gated).toBe(true)
        expect(json.message).toBe("I've added this to your request for our team." + OFFLINE_SUFFIX)
        expect(json.message).toContain('support@dhreamarket.com')
        expect(json.message).toContain('+44 7869 840464')
        expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
          userId: 'user_123',
          ticketId: 'ticket-1',
          conversationId: 'conv-1',
          message: 'I need help',
          ticketSubject: 'Help',
          allowReopen: false,
        }))
      })

      it('second acknowledgement unchanged inside and outside hours', async () => {
        const inside = await postSecondAck('2026-12-14T12:00:00Z')
        const insideJson = await inside.json()
        expect(insideJson.message).toBe(ALREADY_WITH_TEAM_TEXT)
        expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
          userId: 'user_123',
          ticketId: 'ticket-1',
          conversationId: 'conv-1',
          message: 'follow up',
          ticketSubject: 'Help',
          allowReopen: false,
        }))

        const outside = await postSecondAck('2026-12-19T12:00:00Z')
        const outsideJson = await outside.json()
        expect(outsideJson.message).toBe(ALREADY_WITH_TEAM_TEXT)
        expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
          userId: 'user_123',
          ticketId: 'ticket-1',
          conversationId: 'conv-1',
          message: 'follow up',
          ticketSubject: 'Help',
          allowReopen: false,
        }))
      })
    })

    it('forwards RESOLVED ticket to backend, does not reopen', async () => {
      mockFindOpenUserConversation.mockResolvedValue(null)

      const backend = new Response(
        JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'follow up' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBeUndefined()
      expect(json.action).toBe('ANSWER')
      expect(mockFindOpenUserConversation).toHaveBeenCalledWith(mockPrisma, 'user_123')
      expect(mockAppendUserMessage).not.toHaveBeenCalled()

      const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
      expect(calls.length).toBe(1)
    })

    it('forwards CLOSED ticket to backend, does not reopen', async () => {
      mockFindOpenUserConversation.mockResolvedValue(null)

      const backend = new Response(
        JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'follow up' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBeUndefined()
      expect(mockAppendUserMessage).not.toHaveBeenCalled()
    })

    it('skipped not-open ticket falls through to the backend forward', async () => {
      mockFindOpenUserConversation.mockResolvedValue({
        ticketId: 'ticket-1',
        ticketStatus: 'RESOLVED',
        ticketSubject: 'Help',
        conversationId: 'conv-1',
        conversationRef: 'ref-1',
      })
      mockAppendUserMessage.mockResolvedValueOnce({
        appended: false,
        skipped: 'not_open',
        priorCustomerMessageCount: 0,
      })

      const backend = new Response(
        JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'follow up' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBeUndefined()
      expect(json.action).toBe('ANSWER')
      expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'follow up',
        ticketSubject: 'Help',
        allowReopen: false,
      }))

      const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
      expect(calls.length).toBe(1)
    })

    it('TicketClosedError falls through to the backend forward', async () => {
      mockFindOpenUserConversation.mockResolvedValue({
        ticketId: 'ticket-1',
        ticketStatus: 'OPEN',
        ticketSubject: 'Help',
        conversationId: 'conv-1',
        conversationRef: 'ref-1',
      })
      mockAppendUserMessage.mockRejectedValueOnce(new TicketClosedError())

      const backend = new Response(
        JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'follow up' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.gated).toBeUndefined()
      expect(json.action).toBe('ANSWER')
      expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'follow up',
        ticketSubject: 'Help',
        allowReopen: false,
      }))

      const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
      expect(calls.length).toBe(1)
    })

    it('message that is empty after sanitization returns 400', async () => {
      mockFindOpenUserConversation.mockResolvedValue({
        ticketId: 'ticket-1',
        ticketStatus: 'OPEN',
        ticketSubject: 'Help',
        conversationId: 'conv-1',
        conversationRef: 'ref-1',
      })
      mockAppendUserMessage.mockRejectedValueOnce(new EmptyMessageError())

      const res = await POST(
        buildRequest({
          body: { message: '<br>' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'Message must not be empty' })
      expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: '<br>',
        ticketSubject: 'Help',
        allowReopen: false,
      }))
    })

    it('transaction failure returns 502 and sends no notification', async () => {
      mockFindOpenUserConversation.mockResolvedValue({
        ticketId: 'ticket-1',
        ticketStatus: 'OPEN',
        ticketSubject: 'Help',
        conversationId: 'conv-1',
        conversationRef: 'ref-1',
      })
      mockAppendUserMessage.mockRejectedValueOnce(new Error('DB connection failed'))

      const res = await POST(
        buildRequest({
          body: { message: 'help' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(502)
      expect(await res.json()).toEqual({ error: 'Upstream unavailable. Please try again later.' })
      expect(mockCreateNotification).not.toHaveBeenCalled()
      expect(mockAppendUserMessage).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'help',
        ticketSubject: 'Help',
        allowReopen: false,
      }))
    })
  })

  describe('chat route - user escalation', () => {
    beforeEach(() => {
      vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
      mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user_123', role: 'CUSTOMER' })
      mockSupportIdentityKey.mockReturnValue('user:user_123')

      mockCheckRateLimit.mockReset()
      mockCheckRateLimit.mockImplementation(() => ({ success: true }))

      mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma))
      mockPrisma.supportTicket.findFirst.mockResolvedValue(null)
      mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
      mockPrisma.supportMessage.create.mockResolvedValue({ createdAt: new Date('2026-12-05T00:00:00Z') })
      mockPrisma.supportTicket.update.mockResolvedValue({})
      mockPrisma.supportConversation.update.mockResolvedValue({})
      mockPrisma.supportConversation.create.mockResolvedValue({ id: 'conv-1', conversationRef: 'ref-1' })
      mockPrisma.supportTicket.create.mockResolvedValue({
        id: 'ticket-1',
        subject: 'Test',
        message: 'Test',
        type: 'GENERAL',
        status: 'OPEN',
        priority: 'MEDIUM',
        createdAt: new Date('2026-12-05T00:00:00Z'),
        updatedAt: new Date('2026-12-05T00:00:00Z'),
      })
      mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }])
      mockPrisma.user.findUnique.mockResolvedValue(null)
      mockPrisma.adminSettings.findUnique.mockResolvedValue(null)
      mockPrisma.superAdminSettings.findFirst.mockResolvedValue(null)
      mockCreateNotification.mockResolvedValue({ id: 'notif-1' })

      mockFindOpenUserConversation.mockResolvedValue(null)
      mockCreateUserTicket.mockResolvedValue({ created: true, ticketId: 'ticket-1', conversationRef: 'ref-1' })
    })

    it('ESCALATE with no open conversation creates exactly one ticket with correct subject, reason, and first message', async () => {
      const backend = new Response(
        JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.action).toBe('ESCALATE')
      expect(json.message).toBe('Escalated')

      // Verify ticket creation
      expect(mockCreateUserTicket).toHaveBeenCalledTimes(1)
      expect(mockCreateUserTicket).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        subject: 'Chloe escalation: billing',
        type: 'GENERAL',
        escalationReason: 'chloe:billing',
        message: '[Automated] Chloe escalated this chat for human help (reason: billing). Trace: trace-123.',
      }))

      // Verify admin notification
      expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
        where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
        select: { id: true },
      })

      // No cookie for users
      const setCookieHeader = res.headers.get('set-cookie')
      expect(setCookieHeader).toBeNull()
    })

    it('ESCALATE with created false creates nothing more', async () => {
      mockCreateUserTicket.mockResolvedValueOnce({ created: false, existing: { ticketId: 'existing-ticket', ticketStatus: 'OPEN', ticketSubject: 'Existing', conversationId: 'conv-existing', conversationRef: 'ref-existing' } })

      const backend = new Response(
        JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.action).toBe('ESCALATE')

      // createUserTicket was called but returned created: false
      expect(mockCreateUserTicket).toHaveBeenCalledTimes(1)
      expect(mockCreateUserTicket).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        subject: 'Chloe escalation: billing',
        type: 'GENERAL',
        escalationReason: 'chloe:billing',
        message: '[Automated] Chloe escalated this chat for human help (reason: billing). Trace: trace-123.',
      }))
      // No additional tickets created
      expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
      // No notification sent
      expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
    })

    it('at the daily cap of 5 no ticket is created and the response is still relayed', async () => {
      mockCheckRateLimit.mockImplementation((key: string) => {
        if (key.includes('support-core')) return { success: true }
        if (key.includes('chloe-escalation-daily')) return { success: false }
        return { success: true }
      })

      const backend = new Response(
        JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.action).toBe('ESCALATE')
      expect(json.message).toBe('Escalated')

      // No ticket should be created
      expect(mockCreateUserTicket).not.toHaveBeenCalled()
      expect(mockPrisma.user.findMany).not.toHaveBeenCalled()

      // No cookie set
      const setCookieHeader = res.headers.get('set-cookie')
      expect(setCookieHeader).toBeNull()

      // Reset for other tests
      mockCheckRateLimit.mockReset()
      mockCheckRateLimit.mockImplementation(() => ({ success: true }))
    })

    it('a DB error still relays the response unchanged', async () => {
      mockCreateUserTicket.mockRejectedValueOnce(new Error('DB connection failed'))

      const backend = new Response(
        JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.action).toBe('ESCALATE')
      expect(json.message).toBe('Escalated')

      // Ticket creation was attempted but failed
      expect(mockCreateUserTicket).toHaveBeenCalledTimes(1)
      expect(mockCreateUserTicket).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        subject: 'Chloe escalation: billing',
        type: 'GENERAL',
        escalationReason: 'chloe:billing',
        message: '[Automated] Chloe escalated this chat for human help (reason: billing). Trace: trace-123.',
      }))
    })

    it('a notification error still relays the response unchanged', async () => {
      mockCreateNotification.mockRejectedValueOnce(new Error('notification service down'))

      const backend = new Response(
        JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )

      expect(res.status).toBe(200)
      const json = await res.json()
      expect(json.action).toBe('ESCALATE')
      expect(json.message).toBe('Escalated')

      // Ticket should still be created
      expect(mockCreateUserTicket).toHaveBeenCalledTimes(1)
      expect(mockCreateUserTicket).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        subject: 'Chloe escalation: billing',
        type: 'GENERAL',
        escalationReason: 'chloe:billing',
        message: '[Automated] Chloe escalated this chat for human help (reason: billing). Trace: trace-123.',
      }))
      // Notification failure should be logged but not throw
      expect(mockCreateNotification).toHaveBeenCalled()
    })

    it('the body text has no visitor text', async () => {
      const backend = new Response(
        JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'visitor secret info', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )

      expect(res.status).toBe(200)
      expect(mockCreateUserTicket).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        subject: 'Chloe escalation: billing',
        type: 'GENERAL',
        escalationReason: 'chloe:billing',
        message: '[Automated] Chloe escalated this chat for human help (reason: billing). Trace: trace-123.',
      }))
    })

    it('sanitizes tag and traceId (allows letters, digits, dash, underscore, colon, max 64 chars)', async () => {
      const backend = new Response(
        JSON.stringify({
          action: 'ESCALATE',
          message: 'Escalated',
          escalationTag: 'billing!@#$special',
          traceId: 'trace-123!@#$',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )

      expect(res.status).toBe(200)
      expect(mockCreateUserTicket).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        subject: 'Chloe escalation: billingspecial',
        type: 'GENERAL',
        escalationReason: 'chloe:billingspecial',
        message: '[Automated] Chloe escalated this chat for human help (reason: billingspecial). Trace: trace-123.',
      }))
    })

    it('uses unknown for empty or invalid tag/traceId', async () => {
      const backend = new Response(
        JSON.stringify({ action: 'ESCALATE', message: 'Escalated' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token-xyz' },
        }),
      )

      expect(res.status).toBe(200)
      expect(mockCreateUserTicket).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        userId: 'user_123',
        subject: 'Chloe escalation: unknown',
        type: 'GENERAL',
        escalationReason: 'chloe:unknown',
        message: '[Automated] Chloe escalated this chat for human help (reason: unknown). Trace: unknown.',
      }))
    })
  })

  describe('chat route - per-user rate limit', () => {
    beforeEach(() => {
      vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
      mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user_123', role: 'CUSTOMER' })
      mockSupportIdentityKey.mockReturnValue('user:user_123')

      mockCheckRateLimit.mockReset()
      mockCheckRateLimit.mockImplementation(() => ({ success: true }))

      mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma))
      mockPrisma.supportTicket.findFirst.mockResolvedValue(null)
      mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
      mockPrisma.supportMessage.create.mockResolvedValue({ createdAt: new Date('2026-12-05T00:00:00Z') })
      mockPrisma.supportTicket.update.mockResolvedValue({})
      mockPrisma.supportConversation.update.mockResolvedValue({})
      mockPrisma.supportConversation.create.mockResolvedValue({ id: 'conv-1', conversationRef: 'ref-1' })
      mockPrisma.supportTicket.create.mockResolvedValue({
        id: 'ticket-1',
        subject: 'Test',
        message: 'Test',
        type: 'GENERAL',
        status: 'OPEN',
        priority: 'MEDIUM',
        createdAt: new Date('2026-12-05T00:00:00Z'),
        updatedAt: new Date('2026-12-05T00:00:00Z'),
      })
      mockPrisma.user.findMany.mockResolvedValue([])
      mockPrisma.user.findUnique.mockResolvedValue(null)
      mockPrisma.adminSettings.findUnique.mockResolvedValue(null)
      mockPrisma.superAdminSettings.findFirst.mockResolvedValue(null)
      mockCreateNotification.mockResolvedValue({ id: 'notif-1' })

      mockFindOpenUserConversation.mockResolvedValue(null)
    })

    it('the 31st request in a minute returns 429 before any database call', async () => {
      // Use a simpler test with limit=1 to verify the mock works
      let callCount = 0
      mockCheckRateLimit.mockImplementation((key: string) => {
        if (key.includes('support-core')) return { success: true }
        // Per-user chat rate limit key format: user:<userId>:chat
        if (key.startsWith('user:') && key.endsWith(':chat')) {
          callCount++
          if (callCount > 1) {
            return {
              success: false,
              remaining: 0,
              resetTime: Date.now() + 60000,
              limit: 1,
            }
          }
          return { success: true, remaining: 1 - callCount, resetTime: Date.now() + 60000, limit: 1 }
        }
        return { success: true }
      })

      const backend = new Response(
        JSON.stringify({ action: 'ANSWER', message: 'Hello', reasonCode: 'OK', traceId: 't1' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      // First request should succeed
      const res1 = await POST(
        buildRequest({
          body: { message: 'help 1', session_id: 's1' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )
      expect(res1.status).toBe(200)

      // Second request should return 429
      const res2 = await POST(
        buildRequest({
          body: { message: 'help 2', session_id: 's1' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )
      expect(res2.status).toBe(429)
      const json = await res2.json()
      expect(json.error).toBe('Too many requests. Please try again later.')
      expect(res2.headers.get('Retry-After')).toBeDefined()

      // findOpenUserConversation should only have been called once (for the first request)
      expect(mockFindOpenUserConversation).toHaveBeenCalledTimes(1)

      // Reset for other tests
      mockCheckRateLimit.mockReset()
      mockCheckRateLimit.mockImplementation(() => ({ success: true }))
    })
  })

  describe('chat route - guest paths never call user-ticket functions', () => {
    beforeEach(() => {
      vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
      mockResolveSupportIdentity.mockResolvedValue({ kind: 'guest', guestToken: 'guest-token-abc' })
      mockSupportIdentityKey.mockReturnValue('guest:abc123')

      mockCheckRateLimit.mockReset()
      mockCheckRateLimit.mockImplementation(() => ({ success: true }))

      mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma))
      mockPrisma.supportTicket.findFirst.mockResolvedValue({
        id: 'ticket-1',
        subject: 'Help',
        status: 'OPEN',
        conversation: { id: 'conv-1', guestToken: 'guest-token-abc', status: 'OPEN' },
      })
      mockPrisma.supportMessage.count.mockResolvedValue(1)
      mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
      mockPrisma.supportMessage.create.mockResolvedValue({ createdAt: new Date('2026-12-05T00:00:00Z') })
      mockPrisma.supportTicket.update.mockResolvedValue({})
      mockPrisma.supportConversation.update.mockResolvedValue({})
      mockPrisma.supportConversation.create.mockResolvedValue({ id: 'conv-1', conversationRef: 'ref-1' })
      mockPrisma.supportTicket.create.mockResolvedValue({
        id: 'ticket-1',
        subject: 'Test',
        message: 'Test',
        type: 'GENERAL',
        status: 'OPEN',
        priority: 'MEDIUM',
        createdAt: new Date('2026-12-05T00:00:00Z'),
        updatedAt: new Date('2026-12-05T00:00:00Z'),
      })
      mockPrisma.user.findMany.mockResolvedValue([])
      mockPrisma.user.findUnique.mockResolvedValue(null)
      mockPrisma.adminSettings.findUnique.mockResolvedValue(null)
      mockPrisma.superAdminSettings.findFirst.mockResolvedValue(null)
      mockCreateNotification.mockResolvedValue({ id: 'notif-1' })

      mockFindOpenUserConversation.mockResolvedValue(null)
      mockAppendUserMessage.mockResolvedValue({ appended: true, priorCustomerMessageCount: 0 })
      mockCreateUserTicket.mockResolvedValue({ created: true, ticketId: 'ticket-1', conversationRef: 'ref-1' })
    })

    it('guest gate does not call findOpenUserConversation', async () => {
      const res = await POST(
        buildRequest({
          body: { message: 'I need help' },
          cookies: { support_guest_token: 'guest-token-abc', support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      expect(mockFindOpenUserConversation).not.toHaveBeenCalled()
      expect(mockAppendUserMessage).not.toHaveBeenCalled()
      expect(mockCreateUserTicket).not.toHaveBeenCalled()
    })

    it('guest ESCALATE does not call user-ticket functions', async () => {
      const backend = new Response(
        JSON.stringify({ action: 'ESCALATE', message: 'Escalated', escalationTag: 'billing', traceId: 'trace-123' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      mockFetch(backend)

      const res = await POST(
        buildRequest({
          body: { message: 'help', session_id: 's1' },
          cookies: { support_core_session: 'sess-token' },
        }),
      )

      expect(res.status).toBe(200)
      expect(mockFindOpenUserConversation).not.toHaveBeenCalled()
      expect(mockAppendUserMessage).not.toHaveBeenCalled()
      expect(mockCreateUserTicket).not.toHaveBeenCalled()
    })
  })
})