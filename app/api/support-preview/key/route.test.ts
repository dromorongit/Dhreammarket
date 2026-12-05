import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createHash } from 'crypto'
import { POST } from './route'
import {
  signSupportCorePreviewToken,
  SUPPORT_CORE_PREVIEW_COOKIE,
  verifySupportCorePreviewCookie,
} from '@/lib/support-core/proxy'

const BASE_URL = 'http://localhost/api/support-preview/key'

function buildRequest(opts: {
  body?: unknown
  cookies?: Record<string, string>
  headers?: Record<string, string>
}): NextRequest {
  const headers: Record<string, string> = {
    origin: 'http://localhost',
    ...(opts.headers ?? {}),
  }
  if (opts.cookies) {
    headers['cookie'] = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
  return new NextRequest(BASE_URL, {
    method: 'POST',
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
}

function buildFormRequest(opts: {
  body?: string
  cookies?: Record<string, string>
  headers?: Record<string, string>
}): NextRequest {
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    origin: 'http://localhost',
    ...(opts.headers ?? {}),
  }
  if (opts.cookies) {
    headers['cookie'] = Object.entries(opts.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
  return new NextRequest(BASE_URL, {
    method: 'POST',
    headers,
    ...(opts.body !== undefined ? { body: opts.body } : {}),
  })
}

describe('app/api/support-preview/key', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'http://localhost')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('returns 404 when preview mode is off', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'off')
    const res = await POST(buildRequest({ body: { key: 'any' }, headers: { 'x-real-ip': '1.1.1.1' } }))
    expect(res.status).toBe(404)
  })

  it('returns 404 when preview mode is on', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    const res = await POST(buildRequest({ body: { key: 'any' }, headers: { 'x-real-ip': '1.1.1.1' } }))
    expect(res.status).toBe(404)
  })

  it('returns 401 when the key hash is not configured', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const res = await POST(
      buildRequest({ body: { key: 'real-key' }, headers: { 'x-real-ip': '2.2.2.2' } }),
    )
    expect(res.status).toBe(401)
  })

  it('returns 401 for a wrong key (JSON)', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv(
      'SUPPORT_CORE_PREVIEW_KEY_HASH',
      createHash('sha256').update('real-key').digest('hex'),
    )
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const res = await POST(
      buildRequest({ body: { key: 'wrong-key' }, headers: { 'x-real-ip': '3.3.3.3' } }),
    )
    expect(res.status).toBe(401)
  })

  it('returns 303 with relative Location / and sets cookie for the right key (JSON)', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv(
      'SUPPORT_CORE_PREVIEW_KEY_HASH',
      createHash('sha256').update('real-key').digest('hex'),
    )
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')

    const res = await POST(
      buildRequest({ body: { key: 'real-key' }, headers: { 'x-real-ip': '4.4.4.4' } }),
    )
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/')
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toContain(`${SUPPORT_CORE_PREVIEW_COOKIE}=`)
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('Secure')
    expect(cookie.toLowerCase()).toContain('samesite=lax')
    expect(cookie).toContain('Path=/')
    expect(cookie).toContain('Max-Age')

    // The key is never echoed in the response body or placed in the URL.
    const text = await res.text()
    expect(text).not.toContain('real-key')
    expect(res.headers.get('location')).not.toContain('real-key')
  })

  it('issues a cookie that support-core routes accept as valid', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv(
      'SUPPORT_CORE_PREVIEW_KEY_HASH',
      createHash('sha256').update('real-key').digest('hex'),
    )
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')

    const res = await POST(
      buildRequest({ body: { key: 'real-key' }, headers: { 'x-real-ip': '5.5.5.5' } }),
    )
    const cookie = res.headers.get('set-cookie') ?? ''
    const match = cookie.match(`${SUPPORT_CORE_PREVIEW_COOKIE}=([^;]+)`)
    expect(match).not.toBeNull()
    expect(await verifySupportCorePreviewCookie(match![1])).toBe(true)
  })

  it('rate limits key attempts per IP (JSON)', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const ip = '6.6.6.6'
    for (let i = 0; i < 5; i++) {
      const res = await POST(
        buildRequest({ body: { key: 'wrong' }, headers: { 'x-real-ip': ip } }),
      )
      expect(res.status).toBe(401)
    }
    const res = await POST(
      buildRequest({ body: { key: 'wrong' }, headers: { 'x-real-ip': ip } }),
    )
    expect(res.status).toBe(429)
  })

  // --- form-encoded POST tests ---

  it('returns 303 with relative Location / and sets cookie for the right key (form-encoded)', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv(
      'SUPPORT_CORE_PREVIEW_KEY_HASH',
      createHash('sha256').update('real-key').digest('hex'),
    )
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')

    const res = await POST(
      buildFormRequest({ body: 'key=real-key', headers: { 'x-real-ip': '7.7.7.7' } }),
    )
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/')
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toContain(`${SUPPORT_CORE_PREVIEW_COOKIE}=`)
  })

  it('redirects to the preview page with a generic error for a wrong key (form-encoded)', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv(
      'SUPPORT_CORE_PREVIEW_KEY_HASH',
      createHash('sha256').update('real-key').digest('hex'),
    )
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')

    const res = await POST(
      buildFormRequest({ body: 'key=wrong-key', headers: { 'x-real-ip': '8.8.8.8' } }),
    )
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/support-preview?error=1')
    const text = await res.text()
    expect(text).not.toContain('wrong-key')
    expect(text).not.toContain('real-key')
  })

  it('rejects cross-origin requests (bad origin)', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const res = await POST(
      buildFormRequest({
        body: 'key=any',
        headers: { origin: 'https://evil.com', 'x-real-ip': '9.9.9.9' },
      }),
    )
    expect(res.status).toBe(403)
  })

  it('accepts Origin www.dhreamarket.com behind a proxy host', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com,https://www.dhreamarket.com')
    vi.stubEnv(
      'SUPPORT_CORE_PREVIEW_KEY_HASH',
      createHash('sha256').update('real-key').digest('hex'),
    )
    const proxyUrl = 'http://proxy.internal/api/support-preview/key'
    const req = new NextRequest(proxyUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://www.dhreamarket.com',
        'x-real-ip': '10.10.10.10',
      },
      body: 'key=real-key',
    })
    const res = await POST(req)
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/')
  })

  it('logs origin rejection with marker and no secrets', async () => {
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com,https://www.dhreamarket.com')

    const res = await POST(
      buildFormRequest({
        body: 'key=any&cookie=secret-value&authorization=Bearer token',
        headers: { origin: 'https://evil.com', 'x-real-ip': '9.9.9.9' },
      }),
    )
    expect(res.status).toBe(403)

    expect(logSpy).toHaveBeenCalledTimes(1)
    const logged = JSON.parse((logSpy as unknown as ReturnType<typeof vi.fn> & { mock: { calls: unknown[][] } }).mock.calls[0][0] as string)
    expect(logged.marker).toBe('support-core-origin-v2')
    expect(logged.method).toBe('POST')
    expect(logged.origin).toBe('https://evil.com')
    expect(logged.allowlist).toEqual(['https://dhreamarket.com', 'https://www.dhreamarket.com'])
    expect(JSON.stringify(logged)).not.toContain('secret-value')
    expect(JSON.stringify(logged)).not.toContain('Bearer token')
    expect(JSON.stringify(logged)).not.toContain('cookie')
    expect(JSON.stringify(logged)).not.toContain('authorization')

    logSpy.mockRestore()
  })

  it('accepts Origin dhreamarket.com behind a proxy host', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    vi.stubEnv(
      'SUPPORT_CORE_PREVIEW_KEY_HASH',
      createHash('sha256').update('real-key').digest('hex'),
    )
    const proxyUrl = 'http://proxy.internal/api/support-preview/key'
    const req = new NextRequest(proxyUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://dhreamarket.com',
        'x-real-ip': '10.10.10.10',
      },
      body: 'key=real-key',
    })
    const res = await POST(req)
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('/')
  })

  it('rejects missing origin (fail closed)', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const req = new NextRequest(BASE_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-real-ip': '10.10.10.10',
      },
      body: 'key=any',
    })
    const res = await POST(req)
    expect(res.status).toBe(403)
  })

  it('rate limits form-encoded key attempts per IP', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const ip = '11.11.11.11'
    for (let i = 0; i < 5; i++) {
      const res = await POST(
        buildFormRequest({ body: 'key=wrong', headers: { 'x-real-ip': ip } }),
      )
      expect(res.status).toBe(303)
    }
    const res = await POST(
      buildFormRequest({ body: 'key=wrong', headers: { 'x-real-ip': ip } }),
    )
    expect(res.status).toBe(429)
  })
})
