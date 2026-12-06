import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from './route'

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

describe('app/api/support-core/chat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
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
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const res = await POST(buildRequest({ body: { message: 'hi' }, headers: { origin: 'https://evil.example' } }))
    expect(res.status).toBe(403)
  })

  it('rejects logged-in visitors', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const res = await POST(buildRequest({ body: { message: 'hi' }, cookies: { token: 'logged-in-token' } }))
    expect(res.status).toBe(403)
  })

  it('returns 401 when there is no support session cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const res = await POST(buildRequest({ body: { message: 'hi' } }))
    expect(res.status).toBe(401)
  })

  it('validates message size and type', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const noMessage = await POST(buildRequest({ body: {} }))
    expect(noMessage.status).toBe(400)

    const empty = await POST(buildRequest({ body: { message: '' } }))
    expect(empty.status).toBe(400)

    const oversize = await POST(
      buildRequest({ body: { message: 'x'.repeat(5000) }, headers: { 'content-length': String(5000) } }),
    )
    expect(oversize.status).toBe(413)
  })

  it('forwards the session cookie as X-Session-Token and relays a successful answer', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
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
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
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
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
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
    expect(init.headers).toMatchObject({ 'X-Session-Token': 'sess-token-xyz' })
    expect(init.headers['X-Forwarded-For']).toBeUndefined()
  })
})
