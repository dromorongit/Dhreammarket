import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/site-config', () => ({
  SITE_URL: 'https://www.dhreamarket.com',
}))

import { isCrossSiteRequest, allowedOrigins } from '@/lib/request-origin'

const origNodeEnv = process.env.NODE_ENV

function setNodeEnv(value: string): void {
  ;(process.env as Record<string, string | undefined>).NODE_ENV = value
}

function requestWith(headers: Record<string, string>): Request {
  return new Request('https://www.dhreamarket.com/api/auth/login', {
    method: 'POST',
    headers,
  })
}

beforeEach(() => {
  setNodeEnv(origNodeEnv ?? 'test')
})

afterEach(() => {
  setNodeEnv(origNodeEnv ?? 'test')
})

describe('allowedOrigins', () => {
  it('includes the app origin and its www counterpart', () => {
    const origins = allowedOrigins()
    expect(origins).toContain('https://www.dhreamarket.com')
    expect(origins).toContain('https://dhreamarket.com')
  })

  it('includes localhost outside production', () => {
    setNodeEnv('test')
    expect(allowedOrigins()).toContain('http://localhost:3000')
  })

  it('excludes localhost in production', () => {
    setNodeEnv('production')
    expect(allowedOrigins()).not.toContain('http://localhost:3000')
  })
})

describe('isCrossSiteRequest', () => {
  it('allows same origin', () => {
    expect(isCrossSiteRequest(requestWith({ origin: 'https://www.dhreamarket.com' }))).toBe(false)
  })

  it('allows www counterpart', () => {
    expect(isCrossSiteRequest(requestWith({ origin: 'https://dhreamarket.com' }))).toBe(false)
  })

  it('allows absent headers', () => {
    expect(isCrossSiteRequest(requestWith({}))).toBe(false)
  })

  it('allows only sec-fetch-site same-origin with absent origin', () => {
    expect(isCrossSiteRequest(requestWith({ 'sec-fetch-site': 'same-origin' }))).toBe(false)
  })

  it('rejects a foreign origin', () => {
    expect(isCrossSiteRequest(requestWith({ origin: 'https://evil.com' }))).toBe(true)
  })

  it('rejects sec-fetch-site cross-site', () => {
    expect(isCrossSiteRequest(requestWith({ 'sec-fetch-site': 'cross-site' }))).toBe(true)
  })

  it('allows localhost outside production', () => {
    setNodeEnv('test')
    expect(isCrossSiteRequest(requestWith({ origin: 'http://localhost:3000' }))).toBe(false)
  })

  it('rejects localhost in production', () => {
    setNodeEnv('production')
    expect(isCrossSiteRequest(requestWith({ origin: 'http://localhost:3000' }))).toBe(true)
  })

  it('rejects a malformed origin and never throws', () => {
    expect(() => isCrossSiteRequest(requestWith({ origin: 'not-a-url' }))).not.toThrow()
    expect(isCrossSiteRequest(requestWith({ origin: 'not-a-url' }))).toBe(true)
  })

  it('rejects an empty-string origin', () => {
    expect(isCrossSiteRequest(requestWith({ origin: '' }))).toBe(true)
  })
})
