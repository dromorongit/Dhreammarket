import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from './route'
import { getPrisma } from '@/lib/prisma'
import { recordTyping, getTyping, clearTyping } from '@/lib/support-core/typing'

const BASE_URL = 'http://localhost/api/support-core/typing'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
const mockGetPrisma = getPrisma as any

const mockPrisma = vi.hoisted(() => ({
  supportConversation: {
    findFirst: vi.fn(),
  },
}))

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
  guestToken: 'guest-token-abc',
  status: 'OPEN',
  ticket: { id: 'ticket-1', status: 'OPEN' },
}

describe('app/api/support-core/typing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockPrisma.supportConversation.findFirst.mockResolvedValue(baseConversation)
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
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-xyz' } }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ typing: false })
  })

  it('returns typing true with the admin first name when a staff member is typing', async () => {
    recordTyping('ticket-1', 'Prudence')
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ typing: true, name: 'Prudence' })
  })

  it('returns only typing and name fields', async () => {
    recordTyping('ticket-1', 'Prudence')
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
    const body = await res.json()
    expect(Object.keys(body).sort()).toEqual(['name', 'typing'])
  })

  it('visitor cannot read another guest typing status', async () => {
    recordTyping('ticket-2', 'Prudence')
    const res = await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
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
    await GET(buildRequest({ cookies: { support_guest_token: 'guest-token-abc' } }))
    expect(mockPrisma.supportConversation.findFirst).toHaveBeenCalledWith({
      where: { customerType: 'GUEST', guestToken: 'guest-token-abc' },
      include: { ticket: { select: { id: true, status: true } } },
      orderBy: { lastMessageAt: 'desc' },
    })
  })
})
