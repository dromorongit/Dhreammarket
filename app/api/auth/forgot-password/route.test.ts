import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const rateLimitMock = vi.hoisted(() => ({
  rateLimit: vi.fn(() => () => ({ success: true })),
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: rateLimitMock.rateLimit,
}))

const isEmailServiceEnabledMock = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/feature-flags', () => ({
  isEmailServiceEnabled: isEmailServiceEnabledMock,
}))

const sendPasswordResetEmailMock = vi.hoisted(() => vi.fn(() => Promise.resolve({ success: true })))
vi.mock('@/lib/email', () => ({
  sendPasswordResetEmail: sendPasswordResetEmailMock,
}))

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => prismaMock),
}))

import { getPrisma } from '@/lib/prisma'
import { POST } from '@/app/api/auth/forgot-password/route'
const mockGetPrisma = vi.mocked(getPrisma)

function buildRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/auth/forgot-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPrisma.mockReturnValue(prismaMock as any)
  isEmailServiceEnabledMock.mockReturnValue(true)
  prismaMock.user.findUnique.mockResolvedValue(null)
})

describe('POST /api/auth/forgot-password', () => {
  it('returns success and does not send or write when not throttled', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com' }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toEqual({
      message: 'If an account exists with this email, you will receive a password reset link shortly.',
    })
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(1)
    expect(sendPasswordResetEmailMock).not.toHaveBeenCalled()
  })

  it('returns 429 with Retry-After on 4th request with no email and no database write', async () => {
    const email = 'b@example.com'
    for (let i = 0; i < 3; i++) {
      const r = await POST(buildRequest({ email }))
      expect(r.status).toBe(200)
    }

    const throttled = await POST(buildRequest({ email }))
    const body = await throttled.json()

    expect(throttled.status).toBe(429)
    expect(throttled.headers.get('retry-after')).not.toBeNull()
    expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(body).toEqual({
      error:
        'Too many requests for this email address. Please try again later or contact support@dhreamarket.com.',
    })
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(3)
    expect(sendPasswordResetEmailMock).not.toHaveBeenCalled()
  })

  it('leaves a different address unaffected', async () => {
    const email = 'c@example.com'
    for (let i = 0; i < 3; i++) await POST(buildRequest({ email }))

    const response = await POST(buildRequest({ email: 'd@example.com' }))
    expect(response.status).toBe(200)
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(4)
  })

  it('throttles an unknown address exactly like a known one', async () => {
    const email = 'unknown@example.com'
    for (let i = 0; i < 3; i++) await POST(buildRequest({ email }))

    const throttled = await POST(buildRequest({ email }))
    expect(throttled.status).toBe(429)
    expect(throttled.headers.get('retry-after')).not.toBeNull()
    const body = await throttled.json()
    expect(body).toEqual({
      error:
        'Too many requests for this email address. Please try again later or contact support@dhreamarket.com.',
    })
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(3)
  })

  it('rejects a foreign origin with 403 and no database or email call', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com' }, { origin: 'https://evil.com' }))
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
    expect(sendPasswordResetEmailMock).not.toHaveBeenCalled()
  })

  it('allows a same-origin request', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com' }, { origin: 'https://www.dhreamarket.com' }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.message).toContain('password reset link')
  })
})

