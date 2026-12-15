import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'

vi.mock('@/lib/support-core/identity', () => ({
  resolveSupportIdentity: vi.fn(),
}))
import { resolveSupportIdentity } from '@/lib/support-core/identity'
const mockResolveSupportIdentity = resolveSupportIdentity as any

const BASE_URL = 'http://localhost/api/support-core/confirm'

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

describe('app/api/support-core/confirm', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'guest', guestToken: null })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('returns 404 when the flag is off', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'off')
    const res = await POST(buildRequest({ body: { message_id: 'm1', chunk_id: 'c1' } }))
    expect(res.status).toBe(404)
  })

  it('rejects cross-origin requests', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const res = await POST(buildRequest({ body: { message_id: 'm1', chunk_id: 'c1' }, headers: { origin: 'https://evil.example' } }))
    expect(res.status).toBe(403)
  })

  it('rejects logged-in visitors', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'denied' })
    const fetchMock = vi.fn(async () => new Response(''))
    vi.stubGlobal('fetch', fetchMock)
    const res = await POST(buildRequest({ body: { message_id: 'm1', chunk_id: 'c1' }, cookies: { token: 'logged-in-token' } }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Forbidden' })
    // Denied: no backend call is made.
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns 401 when there is no support session cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const res = await POST(buildRequest({ body: { message_id: 'm1', chunk_id: 'c1' } }))
    expect(res.status).toBe(401)
  })

  it('validates required fields', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const missing = await POST(buildRequest({ body: {} }))
    expect(missing.status).toBe(400)

    const noChunk = await POST(buildRequest({ body: { message_id: 'm1' } }))
    expect(noChunk.status).toBe(400)
  })

  it('forwards the session token and relays a successful confirmation', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'CONFIRM', text: 'confirmed', chunk_id: 'c1', title: 'T' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message_id: 'm1', chunk_id: 'c1' },
        cookies: { support_core_session: 'sess-token-xyz' },
      }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.action).toBe('CONFIRM')

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    const [, init] = calls[0] as [string, RequestInit]
    expect(init.headers).toMatchObject({ 'X-Session-Token': 'sess-token-xyz' })
    const sentBody = JSON.parse(init.body as string)
    expect(sentBody).toEqual({ message_id: 'm1', chunk_id: 'c1' })
  })

  it('returns a safe 502 when the backend is unreachable', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('backend timed out')
    }))

    const res = await POST(
      buildRequest({ body: { message_id: 'm1', chunk_id: 'c1' }, cookies: { support_core_session: 'sess' } }),
    )
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'Upstream unavailable. Please try again later.' })

    vi.unstubAllGlobals()
  })

  it('ignores spoofed cf-connecting-ip and x-forwarded-for', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ action: 'CONFIRM', text: 'confirmed', chunk_id: 'c1', title: 'T' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { message_id: 'm1', chunk_id: 'c1' },
        cookies: { support_core_session: 'sess-token-xyz' },
        headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' },
      }),
    )
    expect(res.status).toBe(200)

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    const [, init] = calls[0] as [string, RequestInit]
    expect(init.headers).toMatchObject({ 'X-Session-Token': 'sess-token-xyz' })
    expect(init.headers['X-Forwarded-For']).toBeUndefined()
  })
})
