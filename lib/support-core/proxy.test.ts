import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextResponse } from 'next/server'
import {
  isSupportCoreEnabled,
  supportCoreNotFound,
  getGuaranteedClientIp,
  isSameOrigin,
  supportCoreRateLimit,
  readJsonBody,
  buildProxyHeaders,
  redactSecrets,
  setSessionCookie,
  SUPPORT_CORE_SESSION_COOKIE,
  MAX_REQUEST_BODY_BYTES,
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

  it('isSupportCoreEnabled is false unless SUPPORT_CORE_ENABLED=true', () => {
    vi.stubEnv('SUPPORT_CORE_ENABLED', 'false')
    expect(isSupportCoreEnabled()).toBe(false)

    vi.unstubAllEnvs()
    expect(isSupportCoreEnabled()).toBe(false)

    vi.stubEnv('SUPPORT_CORE_ENABLED', 'true')
    expect(isSupportCoreEnabled()).toBe(true)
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

  it('isSameOrigin allows matching origin and missing origin', () => {
    const same = new Request('http://localhost/api/support-core/session', {
      headers: { origin: 'http://localhost' },
    })
    expect(isSameOrigin(same as unknown as import('next/server').NextRequest)).toBe(true)

    const none = new Request('http://localhost/api/support-core/session')
    expect(isSameOrigin(none as unknown as import('next/server').NextRequest)).toBe(true)

    const cross = new Request('http://localhost/api/support-core/session', {
      headers: { origin: 'https://evil.example' },
    })
    expect(isSameOrigin(cross as unknown as import('next/server').NextRequest)).toBe(false)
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
