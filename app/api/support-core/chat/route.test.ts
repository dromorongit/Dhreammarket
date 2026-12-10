import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'
import { TicketClosedError } from '@/lib/support-core/guest-message'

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
  },
  supportMessage: {
    count: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  supportConversation: {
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
}

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn(() => mockPrisma) }))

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
    mockPrisma.user.findMany.mockResolvedValue([])
    mockPrisma.user.findUnique.mockResolvedValue(null)
    mockPrisma.adminSettings.findUnique.mockResolvedValue(null)
    mockPrisma.superAdminSettings.findFirst.mockResolvedValue(null)
    mockPrisma.notification.create.mockResolvedValue({ id: 'notif-1' })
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
    const res = await POST(buildRequest({ body: { message: 'hi' }, cookies: { token: 'logged-in-token' } }))
    expect(res.status).toBe(403)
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
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()
  })
})
