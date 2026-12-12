import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { POST } from './route'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { recordTyping, getTyping } from '@/lib/support-core/typing'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: vi.fn() }))

const mockGetPrisma = getPrisma as any
const mockRequireAdmin = requireAdmin as any

const mockPrisma = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(),
  },
}))

function buildRequest(opts: {
  body?: unknown
  headers?: Record<string, string>
}): NextRequest {
  const headers: Record<string, string> = {
    origin: 'https://dhreamarket.com',
    ...(opts.headers ?? {}),
  }
  return new NextRequest('http://localhost/api/admin/support/ticket-1/typing', {
    method: 'POST',
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
}

function paramsFor(id: string) {
  return { params: Promise.resolve({ id }) }
}

describe('POST /api/admin/support/[id]/typing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' })
    mockPrisma.user.findUnique.mockResolvedValue({
      profile: { firstName: 'Prudence' },
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('returns 404 when the flag is off', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'off')
    const res = await POST(buildRequest({}), paramsFor('ticket-1'))
    expect(res.status).toBe(404)
  })

  it('returns 200 in preview mode without a preview cookie for an authenticated admin', async () => {
    // Fix: authenticated admins no longer need the visitor preview cookie; only
    // the 'off' mode blocks them. Same-origin and rate-limit checks still apply.
    // Use a distinct ticket id so the rate-limit bucket does not collide with
    // other tests in this file.
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    const res = await POST(buildRequest({}), paramsFor('ticket-99'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  it('requires an admin session', async () => {
    mockRequireAdmin.mockResolvedValue(
      NextResponse.json({ error: 'Authentication required' }, { status: 401 }),
    )
    const res = await POST(buildRequest({}), paramsFor('ticket-1'))
    expect(res.status).toBe(401)
  })

  it('rejects non-admin callers', async () => {
    mockRequireAdmin.mockResolvedValue(
      NextResponse.json({ error: 'Admin access required' }, { status: 403 }),
    )
    const res = await POST(buildRequest({}), paramsFor('ticket-1'))
    expect(res.status).toBe(403)
  })

  it('rejects cross-origin requests', async () => {
    const res = await POST(buildRequest({ headers: { origin: 'https://evil.example' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(403)
  })

  it('records the admin first name and returns ok', async () => {
    const res = await POST(buildRequest({}), paramsFor('ticket-1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(getTyping('ticket-1')).toEqual({ typing: true, name: 'Prudence' })
  })

  it('falls back to "Support" when the admin has no first name', async () => {
    // Fix: an empty first name now records "Support" so the guest typing indicator
    // always has a name to display instead of showing nothing.
    mockPrisma.user.findUnique.mockResolvedValue({ profile: { firstName: null } })
    const res = await POST(buildRequest({}), paramsFor('ticket-2'))
    expect(res.status).toBe(200)
    expect(getTyping('ticket-2')).toEqual({ typing: true, name: 'Support' })
  })

  it('rate limits to about one ping per 2 seconds per admin per conversation', async () => {
    vi.useFakeTimers()
    const first = await POST(buildRequest({}), paramsFor('ticket-9'))
    expect(first.status).toBe(200)

    const second = await POST(buildRequest({}), paramsFor('ticket-9'))
    expect(second.status).toBe(429)

    vi.advanceTimersByTime(2001)
    const third = await POST(buildRequest({}), paramsFor('ticket-9'))
    expect(third.status).toBe(200)
  })

  it('rate limits are per admin per conversation', async () => {
    vi.useFakeTimers()
    await POST(buildRequest({}), paramsFor('ticket-10'))
    expect((await POST(buildRequest({}), paramsFor('ticket-10'))).status).toBe(429)
    expect((await POST(buildRequest({}), paramsFor('ticket-11'))).status).toBe(200)
  })

  it('never reads or stores draft text', async () => {
    const res = await POST(buildRequest({ body: { message: 'secret draft text' } }), paramsFor('ticket-3'))
    expect(res.status).toBe(200)
    const status = getTyping('ticket-3')
    expect(status).toEqual({ typing: true, name: 'Prudence' })
    expect(JSON.stringify(status)).not.toContain('draft')
    expect(JSON.stringify(status)).not.toContain('secret')
  })
})
