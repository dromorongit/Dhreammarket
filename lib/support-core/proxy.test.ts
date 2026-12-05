import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'crypto'
import { SignJWT } from 'jose'
import {
  isSupportCoreAccessAllowed,
  isSupportCoreEnabled,
  isSupportCorePreview,
  supportCoreMode,
  supportCoreNotFound,
  getGuaranteedClientIp,
  isSameOrigin,
  supportCoreRateLimit,
  supportCorePreviewKeyRateLimit,
  readJsonBody,
  buildProxyHeaders,
  redactSecrets,
  setSessionCookie,
  SUPPORT_CORE_SESSION_COOKIE,
  SUPPORT_CORE_PREVIEW_COOKIE,
  MAX_REQUEST_BODY_BYTES,
  signSupportCorePreviewToken,
  verifySupportCorePreviewCookie,
  isSupportCorePreviewKeyValid,
} from '@/lib/support-core/proxy'

function requestWithHeaders(headers: Record<string, string>): Headers {
  return new Request('http://localhost/api/support-core/session', { headers }).headers
}

describe('lib/support-core/proxy', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('supportCoreMode defaults to off and rejects invalid values', () => {
    expect(supportCoreMode()).toBe('off')

    vi.stubEnv('SUPPORT_CORE_MODE', 'off')
    expect(supportCoreMode()).toBe('off')

    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    expect(supportCoreMode()).toBe('preview')

    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    expect(supportCoreMode()).toBe('on')

    vi.stubEnv('SUPPORT_CORE_MODE', 'maybe')
    expect(supportCoreMode()).toBe('off')

    vi.stubEnv('SUPPORT_CORE_MODE', '')
    expect(supportCoreMode()).toBe('off')

    vi.unstubAllEnvs()
  })

  it('isSupportCoreEnabled is true only in on mode', () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'off')
    expect(isSupportCoreEnabled()).toBe(false)
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    expect(isSupportCoreEnabled()).toBe(false)
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    expect(isSupportCoreEnabled()).toBe(true)
    vi.unstubAllEnvs()
  })

  it('supportCoreNotFound returns 404', () => {
    const res = supportCoreNotFound()
    expect(res.status).toBe(404)
  })

  it('getGuaranteedClientIp ignores cf-connecting-ip and x-forwarded-for', () => {
    expect(getGuaranteedClientIp(requestWithHeaders({ 'cf-connecting-ip': '203.0.113.9' }))).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({ 'cf-connecting-ip': '1.2.3.4', 'x-real-ip': '5.6.7.8' }))).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-forwarded-for': '203.0.113.9' }))).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }))).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({ 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' }))).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({ 'cf-connecting-ip': 'not-an-ip' }))).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({}))).toBeNull()
  })

  it('getGuaranteedClientIp ignores X-Real-IP and X-Forwarded-By default', () => {
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-real-ip': '203.0.113.9' }))).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-forwarded-for': '203.0.113.9' }))).toBeNull()
    expect(
      getGuaranteedClientIp(requestWithHeaders({ 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' })),
    ).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-real-ip': '', 'cf-connecting-ip': '203.0.113.9' }))).toBeNull()
  })

  it('getGuaranteedClientIp trusts a single X-Real-IP when SUPPORT_CORE_TRUST_X_REAL_IP=true', () => {
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-real-ip': '203.0.113.9' }))).toBe('203.0.113.9')
    vi.unstubAllEnvs()
  })

  it('getGuaranteedClientIp rejects multiple X-Real-IP values', () => {
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-real-ip': '203.0.113.9, 198.51.100.4' }))).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-real-ip': '203.0.113.9 198.51.100.4' }))).toBeNull()
    vi.unstubAllEnvs()
  })

  it('getGuaranteedClientIp rejects invalid X-Real-IP', () => {
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-real-ip': 'not-an-ip' }))).toBeNull()
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-real-ip': '' }))).toBeNull()
    vi.unstubAllEnvs()
  })

  it('getGuaranteedClientIp never trusts X-Forwarded-For even when flag is enabled', () => {
    vi.stubEnv('SUPPORT_CORE_TRUST_X_REAL_IP', 'true')
    expect(getGuaranteedClientIp(requestWithHeaders({ 'x-forwarded-for': '203.0.113.9' }))).toBeNull()
    expect(
      getGuaranteedClientIp(requestWithHeaders({ 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' })),
    ).toBe('203.0.113.9')
    vi.unstubAllEnvs()
  })

  it('isSameOrigin accepts allowed origin behind an internal proxy host', () => {
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    const behindProxy = new Request('http://proxy.internal/api/support-core/session', {
      headers: { origin: 'https://dhreamarket.com' },
    })
    expect(
      isSameOrigin(behindProxy as unknown as import('next/server').NextRequest),
    ).toBe(true)
    vi.unstubAllEnvs()
  })

  it('isSameOrigin rejects other origins', () => {
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    const other = new Request('http://proxy.internal/api/support-core/session', {
      headers: { origin: 'https://evil.example' },
    })
    expect(
      isSameOrigin(other as unknown as import('next/server').NextRequest),
    ).toBe(false)
    vi.unstubAllEnvs()
  })

  it('isSameOrigin rejects lookalike origins', () => {
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    const lookalike = new Request('http://proxy.internal/api/support-core/session', {
      headers: { origin: 'https://dhreamarket.com.evil.example' },
    })
    expect(
      isSameOrigin(lookalike as unknown as import('next/server').NextRequest),
    ).toBe(false)
    vi.unstubAllEnvs()
  })

  it('isSameOrigin accepts GET with no Origin but Sec-Fetch-Site: same-origin', () => {
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    const sameSiteGet = new Request('http://proxy.internal/api/support-core/session', {
      method: 'GET',
      headers: { 'sec-fetch-site': 'same-origin' },
    })
    expect(
      isSameOrigin(sameSiteGet as unknown as import('next/server').NextRequest),
    ).toBe(true)
    vi.unstubAllEnvs()
  })

  it('isSameOrigin rejects GET with no Origin and no Sec-Fetch-Site', () => {
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    const noHeaders = new Request('http://proxy.internal/api/support-core/session', {
      method: 'GET',
    })
    expect(
      isSameOrigin(noHeaders as unknown as import('next/server').NextRequest),
    ).toBe(false)
    vi.unstubAllEnvs()
  })

  it('isSameOrigin rejects GET with no Origin but cross-site Sec-Fetch-Site', () => {
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    const crossSite = new Request('http://proxy.internal/api/support-core/session', {
      method: 'GET',
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    expect(
      isSameOrigin(crossSite as unknown as import('next/server').NextRequest),
    ).toBe(false)
    vi.unstubAllEnvs()
  })

  it('isSameOrigin accepts GET with an allowed Origin', () => {
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    const withOrigin = new Request('http://proxy.internal/api/support-core/session', {
      method: 'GET',
      headers: { origin: 'https://dhreamarket.com' },
    })
    expect(
      isSameOrigin(withOrigin as unknown as import('next/server').NextRequest),
    ).toBe(true)
    vi.unstubAllEnvs()
  })

  it('isSameOrigin rejects GET with a foreign Origin', () => {
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    const foreign = new Request('http://proxy.internal/api/support-core/session', {
      method: 'GET',
      headers: { origin: 'https://evil.example' },
    })
    expect(
      isSameOrigin(foreign as unknown as import('next/server').NextRequest),
    ).toBe(false)
    vi.unstubAllEnvs()
  })

  it('isSameOrigin rejects POST without Origin', () => {
    vi.stubEnv('SUPPORT_CORE_ALLOWED_ORIGIN', 'https://dhreamarket.com')
    const postNoOrigin = new Request('http://proxy.internal/api/support-core/session', {
      method: 'POST',
    })
    expect(
      isSameOrigin(postNoOrigin as unknown as import('next/server').NextRequest),
    ).toBe(false)
    vi.unstubAllEnvs()
  })

  it('isSameOrigin rejects all origins when allowlist is not configured', () => {
    vi.unstubAllEnvs()
    const anyOrigin = new Request('http://proxy.internal/api/support-core/session', {
      method: 'GET',
      headers: { origin: 'https://dhreamarket.com' },
    })
    expect(
      isSameOrigin(anyOrigin as unknown as import('next/server').NextRequest),
    ).toBe(false)
  })

  it('buildProxyHeaders sends proxy secret + forwarded IP only when IP known', () => {
    vi.stubEnv('SUPPORT_CORE_PROXY_SECRET', 'proxy-secret')
    const withIp = buildProxyHeaders('203.0.113.9', { 'X-Session-Token': 'tok' })
    expect(withIp['X-Proxy-Secret']).toBe('proxy-secret')
    expect(withIp['X-Forwarded-For']).toBe('203.0.113.9')
    expect(withIp['X-Session-Token']).toBe('tok')

    const noIp = buildProxyHeaders(null, { 'X-Session-Token': 'tok' })
    expect(noIp['X-Proxy-Secret']).toBeUndefined()
    expect(noIp['X-Forwarded-For']).toBeUndefined()
    expect(noIp['X-Session-Token']).toBe('tok')
    vi.unstubAllEnvs()
  })

  it('readJsonBody rejects oversize and invalid JSON', async () => {
    const long = 'a'.repeat(MAX_REQUEST_BODY_BYTES + 1)
    const over = new Request('http://localhost/api/support-core/session', {
      method: 'POST',
      headers: {
        'content-length': String(MAX_REQUEST_BODY_BYTES + 1),
        'content-type': 'application/json',
      },
      body: long,
    })
    const overResult = await readJsonBody(over as unknown as import('next/server').NextRequest)
    expect(overResult.ok).toBe(false)
    if (!overResult.ok) expect(overResult.response.status).toBe(413)

    const bad = new Request('http://localhost/api/support-core/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    })
    const badResult = await readJsonBody(bad as unknown as import('next/server').NextRequest)
    expect(badResult.ok).toBe(false)
    if (!badResult.ok) expect(badResult.response.status).toBe(400)

    const ok = new Request('http://localhost/api/support-core/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'hi' }),
    })
    const okResult = await readJsonBody(ok as unknown as import('next/server').NextRequest)
    expect(okResult.ok).toBe(true)
    if (okResult.ok) expect(okResult.body).toEqual({ message: 'hi' })
  })

  it('redactSecrets strips session and secret fields', () => {
    const obj = {
      session_id: 's1',
      session_token: 'secret-token',
      message: 'hi',
      S2S_SECRET: 'should-be-gone',
      proxy_secret: 'should-be-gone',
      nested: { authorization: 'Bearer x', ok: true },
    }
    const cleaned = redactSecrets(obj)
    expect(cleaned).toEqual({
      session_id: 's1',
      message: 'hi',
      nested: { ok: true },
    })
  })

  it('setSessionCookie sets HttpOnly Secure cookie', () => {
    const res = NextResponse.json({ ok: true })
    setSessionCookie(res, 'tok123')
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toContain(`${SUPPORT_CORE_SESSION_COOKIE}=tok123`)
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('Secure')
    expect(cookie.toLowerCase()).toContain('samesite=lax')
    expect(cookie).toContain('Path=/')
  })
})

describe('preview mode access', () => {
  function previewRequest(token: string | null): NextRequest {
    const headers: Record<string, string> = {}
    if (token !== null) headers['cookie'] = `${SUPPORT_CORE_PREVIEW_COOKIE}=${token}`
    return new NextRequest('http://localhost/support-preview', { headers })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('off mode is never accessible', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'off')
    expect(await isSupportCoreAccessAllowed(previewRequest(null))).toBe(false)
    expect(await isSupportCoreAccessAllowed(previewRequest('some-token'))).toBe(false)
  })

  it('preview mode is inaccessible without a cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    expect(await isSupportCoreAccessAllowed(previewRequest(null))).toBe(false)
  })

  it('preview mode is accessible with a valid signed cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const token = await signSupportCorePreviewToken()
    expect(await isSupportCoreAccessAllowed(previewRequest(token))).toBe(true)
  })

  it('preview mode rejects a forged cookie (wrong signature)', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'wrong')
    const forged = await signSupportCorePreviewToken()
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'right')
    expect(await isSupportCoreAccessAllowed(previewRequest(forged))).toBe(false)
  })

  it('preview mode rejects an expired cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'preview')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const secret = new TextEncoder().encode('secret')
    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime(Math.floor(Date.now() / 1000) - 100)
      .sign(secret)
    expect(await isSupportCoreAccessAllowed(previewRequest(expired))).toBe(false)
  })

  it('on mode is accessible without a cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    expect(await isSupportCoreAccessAllowed(previewRequest(null))).toBe(true)
  })

  it('invalid mode is treated as off', async () => {
    vi.stubEnv('SUPPORT_CORE_MODE', 'not-a-mode')
    expect(await isSupportCoreAccessAllowed(previewRequest(null))).toBe(false)
    expect(await isSupportCoreAccessAllowed(previewRequest('token'))).toBe(false)
  })
})

describe('preview cookie signing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('signs and verifies a token round trip', async () => {
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const token = await signSupportCorePreviewToken()
    expect(typeof token).toBe('string')
    expect(token.length).toBeGreaterThan(0)
    expect(await verifySupportCorePreviewCookie(token)).toBe(true)
  })

  it('rejects a tampered cookie', async () => {
    vi.stubEnv('SUPPORT_CORE_PREVIEW_SECRET', 'secret')
    const token = await signSupportCorePreviewToken()
    const tampered = token.slice(0, -2) + '00'
    expect(await verifySupportCorePreviewCookie(tampered)).toBe(false)
  })

  it('returns false when the signing secret is not configured', async () => {
    expect(await verifySupportCorePreviewCookie('anything')).toBe(false)
  })
})

describe('preview key validation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('validates a key whose SHA-256 matches SUPPORT_CORE_PREVIEW_KEY_HASH', async () => {
    const key = 'preview-tester-key-123'
    const hash = createHash('sha256').update(key).digest('hex')
    vi.stubEnv('SUPPORT_CORE_PREVIEW_KEY_HASH', hash)
    expect(isSupportCorePreviewKeyValid(key)).toBe(true)
  })

  it('rejects a wrong key', async () => {
    vi.stubEnv('SUPPORT_CORE_PREVIEW_KEY_HASH', createHash('sha256').update('real-key').digest('hex'))
    expect(isSupportCorePreviewKeyValid('wrong-key')).toBe(false)
  })

  it('returns false when the hash env is missing or invalid', async () => {
    expect(isSupportCorePreviewKeyValid('any-key')).toBe(false)
    vi.stubEnv('SUPPORT_CORE_PREVIEW_KEY_HASH', 'not-hex')
    expect(isSupportCorePreviewKeyValid('any-key')).toBe(false)
  })

  it('rejects empty or non-string keys', async () => {
    vi.stubEnv('SUPPORT_CORE_PREVIEW_KEY_HASH', createHash('sha256').update('k').digest('hex'))
    expect(isSupportCorePreviewKeyValid('')).toBe(false)
    expect(isSupportCorePreviewKeyValid(null)).toBe(false)
    expect(isSupportCorePreviewKeyValid(123)).toBe(false)
  })
})

describe('preview key rate limit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('allows attempts up to the limit then rejects', () => {
    const ip = '203.0.113.9'
    for (let i = 0; i < 5; i++) {
      expect(supportCorePreviewKeyRateLimit(ip).success).toBe(true)
    }
    const limited = supportCorePreviewKeyRateLimit(ip)
    expect(limited.success).toBe(false)
    expect(limited.response.status).toBe(429)
  })
})
