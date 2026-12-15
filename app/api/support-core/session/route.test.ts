import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { SignJWT } from 'jose'
import { POST } from './route'
import {
  signSupportCorePreviewToken,
  SUPPORT_CORE_PREVIEW_COOKIE,
} from '@/lib/support-core/proxy'

vi.mock('@/lib/support-core/identity', () => ({
  resolveSupportIdentity: vi.fn(),
}))
import { resolveSupportIdentity } from '@/lib/support-core/identity'
const mockResolveSupportIdentity = resolveSupportIdentity as any

const BASE_URL = 'http://localhost/api/support-core/session'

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

describe('app/api/support-core/session', () => {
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
    const res = await POST(buildRequest({}))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('returns 404 when the flag is unset', async () => {
    const res = await POST(buildRequest({}))
    expect(res.status).toBe(404)
  })

  it('rejects cross-origin requests', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const res = await POST(buildRequest({ body: {}, headers: { origin: 'https://evil.example' } }))
    expect(res.status).toBe(403)
  })

  it('rejects logged-in visitors (anonymous only)', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'denied' })
    const fetchMock = vi.fn(async () => new Response(''))
    vi.stubGlobal('fetch', fetchMock)
    const res = await POST(buildRequest({ body: {}, cookies: { token: 'logged-in-token' } }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Forbidden' })
    // Denied: no backend call is made.
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lets a verified user through the guard; client user_ref is not forwarded', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubEnv('SUPPORT_CORE_S2S_SECRET', 's2s-secret')
    vi.stubEnv('SUPPORT_CORE_PROXY_SECRET', 'proxy-secret')
    mockResolveSupportIdentity.mockResolvedValue({ kind: 'user', userId: 'user_123', role: 'CUSTOMER' })

    const backend = new Response(
      JSON.stringify({ session_id: 's1', session_token: 'token-abc', expires_at: '2026-12-05T00:00:00Z' }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: { user_ref: 'client-supplied-ref' },
        headers: { 'cf-connecting-ip': '203.0.113.9' },
      }),
    )
    // Not 403: the guard let the user through to the handler.
    expect(res.status).not.toBe(403)

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    expect(calls.length).toBe(1)
    const [, init] = calls[0] as [string, RequestInit]
    const sentBody = JSON.parse(init.body as string)
    expect(sentBody).not.toHaveProperty('user_ref')
  })

  it('rejects oversize bodies', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const res = await POST(
      buildRequest({
        body: { message: 'x'.repeat(5000) },
        headers: { 'content-length': String(5000) },
      }),
    )
    expect(res.status).toBe(413)
  })

  it('creates a session and stores the token in an HttpOnly Secure cookie, never in the body', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubEnv('SUPPORT_CORE_S2S_SECRET', 's2s-secret')
    vi.stubEnv('SUPPORT_CORE_PROXY_SECRET', 'proxy-secret')

    const backend = new Response(
      JSON.stringify({ session_id: 's1', session_token: 'token-abc', expires_at: '2026-12-05T00:00:00Z' }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: {},
        headers: { 'cf-connecting-ip': '203.0.113.9' },
      }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.session_id).toBe('s1')
    expect(json.expires_at).toBe('2026-12-05T00:00:00Z')
    expect(json.session_token).toBeUndefined()

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    expect(calls.length).toBe(1)
    const [url, init] = calls[0] as [string, RequestInit]
    expect(url).toBe('http://backend.example/ai-support/sessions')
    expect(init.headers).toMatchObject({ 'X-S2S-Secret': 's2s-secret' })
    expect(init.headers['X-Forwarded-For']).toBeUndefined()
    expect(init.headers['X-Proxy-Secret']).toBeUndefined()

    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('support_core_session=token-abc')
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('Secure')
  })

  it('strips secrets from backend error responses', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    const backend = new Response(
      JSON.stringify({ error: 'forbidden', requestId: 'r1', session_token: 'leaked-token' }),
      { status: 403, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(buildRequest({ body: {} }))
    expect(res.status).toBe(403)
    const json = await res.json()
    expect(json.session_token).toBeUndefined()
    expect(json.error).toBe('forbidden')
  })

  it('returns a safe 502 when the backend times out or errors', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('backend timed out')
    }))

    const res = await POST(buildRequest({ body: {} }))
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'Upstream unavailable. Please try again later.' })

    vi.unstubAllGlobals()
  })

  it('forwards a trusted X-Real-IP as X-Forwarded-For only when SUPPORT_CORE_TRUST_X_REAL_IP=true', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubEnv('SUPPORT_CORE_S2S_SECRET', 's2s-secret')
    vi.stubEnv('SUPPORT_CORE_PROXY_SECRET', 'proxy-secret')
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')

    const backend = new Response(
      JSON.stringify({ session_id: 's1', session_token: 'token-abc', expires_at: '2026-12-05T00:00:00Z' }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: {},
        headers: { 'x-real-ip': '203.0.113.9' },
      }),
    )
    expect(res.status).toBe(201)

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    const [, init] = calls[0] as [string, RequestInit]
    expect(init.headers).toMatchObject({ 'X-Forwarded-For': '203.0.113.9', 'X-Proxy-Secret': 'proxy-secret' })
  })

  it('does not forward X-Forwarded-For from the browser when SUPPORT_CORE_TRUST_X_REAL_IP is unset', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubEnv('SUPPORT_CORE_S2S_SECRET', 's2s-secret')
    vi.stubEnv('SUPPORT_CORE_PROXY_SECRET', 'proxy-secret')

    const backend = new Response(
      JSON.stringify({ session_id: 's1', session_token: 'token-abc', expires_at: '2026-12-05T00:00:00Z' }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: {},
        headers: { 'x-forwarded-for': '1.2.3.4' },
      }),
    )
    expect(res.status).toBe(201)

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    const [, init] = calls[0] as [string, RequestInit]
    expect(init.headers['X-Forwarded-For']).toBeUndefined()
  })

  it('ignores spoofed cf-connecting-ip and x-forwarded-for', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubEnv('SUPPORT_CORE_S2S_SECRET', 's2s-secret')
    vi.stubEnv('SUPPORT_CORE_PROXY_SECRET', 'proxy-secret')

    const backend = new Response(
      JSON.stringify({ session_id: 's1', session_token: 'token-abc', expires_at: '2026-12-05T00:00:00Z' }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(
      buildRequest({
        body: {},
        headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' },
      }),
    )
    expect(res.status).toBe(201)

    const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: unknown[] } }).mock.calls
    const [, init] = calls[0] as [string, RequestInit]
    expect(init.headers['X-Forwarded-For']).toBeUndefined()
    expect(init.headers['X-Proxy-Secret']).toBeUndefined()
  })

  it('returns 503 when the backend is not configured, never 500', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    // SUPPORT_CORE_BASE_URL is intentionally not stubbed.
    const res = await POST(
      buildRequest({
        body: {},
        headers: { origin: 'https://dhreamarket.com' },
      }),
    )
    expect(res.status).toBe(503)
    const json = await res.json()
    expect(json.error).toBe('Support backend is not configured. Please try again later.')
  })

  it('returns 502 when the backend returns an unexpected error response, never 500', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')

    const backend = new Response('unexpected body', {
      status: 500,
      headers: { 'content-type': 'text/plain' },
    })
    vi.stubGlobal('fetch', vi.fn(async () => backend))

    const res = await POST(
      buildRequest({
        body: {},
        headers: { origin: 'https://dhreamarket.com' },
      }),
    )
    expect(res.status).toBe(502)
    vi.unstubAllGlobals()
  })
})

describe('preview mode gating', () => {
  function previewRequest(cookie: string | null, body: unknown = {}): NextRequest {
    const headers: Record<string, string> = { origin: 'https://dhreamarket.com' }
    if (cookie !== null) headers['cookie'] = `${SUPPORT_CORE_PREVIEW_COOKIE}=${cookie}`
    return new NextRequest(BASE_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('returns 404 in off mode', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'off')
    const res = await POST(previewRequest(null))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('returns 404 in preview mode without a cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    const res = await POST(previewRequest(null))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('does not return 404 in preview mode with a valid signed cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('backend down')
    }))
    const token = await signSupportCorePreviewToken()
    const res = await POST(previewRequest(token))
    expect(res.status).toBe(502)
  })

  it('returns 404 in preview mode with a forged cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'wrong')
    const forged = await signSupportCorePreviewToken()
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'right')
    const res = await POST(previewRequest(forged))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('returns 404 in preview mode with an expired cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const secret = new TextEncoder().encode('secret')
    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime(Math.floor(Date.now() / 1000) - 100)
      .sign(secret)
    const res = await POST(previewRequest(expired))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  it('works in on mode without a cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    vi.stubEnv('SUPPORT_CORE_BASE_URL', 'http://backend.example')
    vi.stubEnv('SUPPORT_CORE_S2S_SECRET', 's2s-secret')
    vi.stubEnv('SUPPORT_CORE_PROXY_SECRET', 'proxy-secret')

    const backend = new Response(
      JSON.stringify({ session_id: 's1', session_token: 't', expires_at: '2026-12-05T00:00:00Z' }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    )
    mockFetch(backend)

    const res = await POST(previewRequest(null, {}))
    expect(res.status).toBe(201)
  })
})
