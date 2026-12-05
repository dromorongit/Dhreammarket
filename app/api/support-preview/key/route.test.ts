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
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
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

describe('app/api/support-preview/key', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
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

  it('returns 401 for a wrong key', async () => {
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

  it('sets a signed HttpOnly Secure cookie and redirects for the right key', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv(
      'SUPPORT_CORE_PREVIEW_KEY_HASH',
      createHash('sha256').update('real-key').digest('hex'),
    )
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')

    const res = await POST(
      buildRequest({ body: { key: 'real-key' }, headers: { 'x-real-ip': '4.4.4.4' } }),
    )
    expect(res.status).toBe(302)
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

  it('rate limits key attempts per IP', async () => {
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
})
