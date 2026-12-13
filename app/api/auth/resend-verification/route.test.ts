import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const rateLimitMock = vi.hoisted(() => ({
  rateLimit: vi.fn(() => () => ({ success: true })),
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: rateLimitMock.rateLimit,
}))

const hashOTPMock = vi.hoisted(() => vi.fn(() => 'hashed_otp'))
const generateOTPMock = vi.hoisted(() => vi.fn(() => '123456'))
vi.mock('@/lib/auth', () => ({
  hashOTP: hashOTPMock,
  generateOTP: generateOTPMock,
}))

const isEmailServiceEnabledMock = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/feature-flags', () => ({
  isEmailServiceEnabled: isEmailServiceEnabledMock,
}))

const sendEmailVerificationEmailMock = vi.hoisted(() => vi.fn(() => Promise.resolve({ success: true })))
vi.mock('@/lib/email', () => ({
  sendEmailVerificationEmail: sendEmailVerificationEmailMock,
}))

const prismaMock = vi.hoisted(() => ({
  pendingRegistration: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
}))
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => prismaMock),
}))

import { getPrisma } from '@/lib/prisma'
import { hashOTP } from '@/lib/auth'
import { POST } from '@/app/api/auth/resend-verification/route'
const mockGetPrisma = vi.mocked(getPrisma)
const mockHashOTP = vi.mocked(hashOTP)

function buildRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/auth/resend-verification', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPrisma.mockReturnValue(prismaMock as any)
  mockHashOTP.mockReturnValue('hashed_otp')
  isEmailServiceEnabledMock.mockReturnValue(true)
  prismaMock.pendingRegistration.findUnique.mockResolvedValue({
    id: 'reg_1',
    email: 'user@example.com',
    name: 'User',
  })
  prismaMock.pendingRegistration.update.mockResolvedValue({})
})

describe('POST /api/auth/resend-verification', () => {
  it('returns success and sends when not throttled', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com' }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toEqual({
      message: 'If an account exists with this email, a verification code will be sent.',
    })
    expect(prismaMock.pendingRegistration.update).toHaveBeenCalledTimes(1)
    expect(sendEmailVerificationEmailMock).toHaveBeenCalledTimes(1)
  })

  it('returns 429 with Retry-After on 6th request with no email and no database write', async () => {
    const email = 'b@example.com'
    for (let i = 0; i < 5; i++) {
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
    expect(prismaMock.pendingRegistration.findUnique).toHaveBeenCalledTimes(5)
    expect(prismaMock.pendingRegistration.update).toHaveBeenCalledTimes(5)
    expect(sendEmailVerificationEmailMock).toHaveBeenCalledTimes(5)
  })

  it('leaves a different address unaffected', async () => {
    const email = 'c@example.com'
    for (let i = 0; i < 5; i++) await POST(buildRequest({ email }))

    const response = await POST(buildRequest({ email: 'd@example.com' }))
    expect(response.status).toBe(200)
    expect(prismaMock.pendingRegistration.findUnique).toHaveBeenCalledTimes(6)
  })

  it('throttles an unknown address exactly like a known one', async () => {
    const email = 'unknown@example.com'
    for (let i = 0; i < 5; i++) await POST(buildRequest({ email }))

    const throttled = await POST(buildRequest({ email }))
    expect(throttled.status).toBe(429)
    expect(throttled.headers.get('retry-after')).not.toBeNull()
    const body = await throttled.json()
    expect(body).toEqual({
      error:
        'Too many requests for this email address. Please try again later or contact support@dhreamarket.com.',
    })
    expect(prismaMock.pendingRegistration.findUnique).toHaveBeenCalledTimes(5)
  })

  it('rejects a foreign origin with 403 and no database or email call', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com' }, { origin: 'https://evil.com' }))
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(prismaMock.pendingRegistration.findUnique).not.toHaveBeenCalled()
    expect(sendEmailVerificationEmailMock).not.toHaveBeenCalled()
  })

  it('allows a same-origin request', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com' }, { origin: 'https://www.dhreamarket.com' }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.message).toContain('verification code')
  })
})
