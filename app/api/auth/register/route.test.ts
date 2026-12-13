import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const rateLimitMock = vi.hoisted(() => ({
  rateLimit: vi.fn(() => () => ({ success: true })),
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: rateLimitMock.rateLimit,
}))

const validatePasswordMock = vi.hoisted(() => vi.fn(() => null))
vi.mock('@/lib/password-validation', () => ({
  validatePassword: validatePasswordMock,
}))

const hashPasswordMock = vi.hoisted(() => vi.fn(() => 'hashed_pw'))
const generateTokenMock = vi.hoisted(() => vi.fn(() => 'token_123'))
const generateOTPMock = vi.hoisted(() => vi.fn(() => 'otp_123'))
const hashOTPMock = vi.hoisted(() => vi.fn(() => 'hashed_otp'))
const creditInfluencerSignupBonusMock = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const processReferralSignupMock = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('@/lib/auth', () => ({
  hashPassword: hashPasswordMock,
  generateToken: generateTokenMock,
  generateOTP: generateOTPMock,
  hashOTP: hashOTPMock,
}))
vi.mock('@/lib/influencer/signup-bonus', () => ({
  creditInfluencerSignupBonus: creditInfluencerSignupBonusMock,
}))
vi.mock('@/lib/loyalty/process-referral-signup', () => ({
  processReferralSignup: processReferralSignupMock,
}))

const sendEmailVerificationEmailMock = vi.hoisted(() => vi.fn(() => Promise.resolve({ success: true })))
vi.mock('@/lib/email', () => ({
  sendEmailVerificationEmail: sendEmailVerificationEmailMock,
}))

const prismaMock = vi.hoisted(() => ({
  pendingRegistration: { deleteMany: vi.fn(), upsert: vi.fn() },
  user: { findUnique: vi.fn(), create: vi.fn() },
  profile: { create: vi.fn() },
  session: { create: vi.fn() },
  $transaction: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => prismaMock),
}))

const isEmailServiceEnabledMock = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/lib/feature-flags', () => ({
  isEmailServiceEnabled: isEmailServiceEnabledMock,
}))

import { getPrisma } from '@/lib/prisma'
import { shouldSendAuthEmail, emailThrottleStore } from '@/lib/email-throttle'
import { POST } from '@/app/api/auth/register/route'
const mockGetPrisma = vi.mocked(getPrisma)

function buildRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const baseBody = {
  email: 'newuser@example.com',
  ageConsent: true,
  role: 'CUSTOMER' as const,
  name: 'New User',
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPrisma.mockReturnValue(prismaMock as any)
  validatePasswordMock.mockReturnValue(null)
  hashPasswordMock.mockResolvedValue('hashed_pw')
  generateOTPMock.mockReturnValue('otp_123')
  hashOTPMock.mockResolvedValue('hashed_otp')
  isEmailServiceEnabledMock.mockReturnValue(false)
  prismaMock.user.findUnique.mockResolvedValue(null)
  prismaMock.pendingRegistration.upsert.mockResolvedValue({ id: 'reg_1', email: 'newuser@example.com' })
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock))
  prismaMock.user.create.mockResolvedValue({ id: 'user_1', email: 'newuser@example.com', role: 'CUSTOMER' })
  prismaMock.profile.create.mockResolvedValue({})
  prismaMock.session.create.mockResolvedValue({})
  sendEmailVerificationEmailMock.mockResolvedValue({ success: true })
  creditInfluencerSignupBonusMock.mockResolvedValue(undefined)
  processReferralSignupMock.mockResolvedValue(undefined)
  generateTokenMock.mockReturnValue('token_123')
  emailThrottleStore.clear()
})

describe('POST /api/auth/register', () => {
  it('rejects a 6-character password with the shared validator message', async () => {
    validatePasswordMock.mockReturnValue('Password must be at least 8 characters long')

    const response = await POST(buildRequest({ ...baseBody, password: 'abc123' }))
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body).toEqual({ error: 'Password must be at least 8 characters long' })
    expect(validatePasswordMock).toHaveBeenCalledWith('abc123')
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
  })

  it('rejects a password missing required classes with the shared validator message', async () => {
    validatePasswordMock.mockReturnValue('Password must contain at least one uppercase letter')

    const response = await POST(buildRequest({ ...baseBody, password: 'lowercase1!' }))
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body).toEqual({ error: 'Password must contain at least one uppercase letter' })
    expect(validatePasswordMock).toHaveBeenCalledWith('lowercase1!')
  })

  it('accepts a password that meets the change-password rule', async () => {
    validatePasswordMock.mockReturnValue(null)

    const response = await POST(buildRequest({ ...baseBody, password: 'NewPass1!' }))
    const body = await response.json()

    expect(response.status).toBe(201)
    expect(validatePasswordMock).toHaveBeenCalledWith('NewPass1!')
    expect(hashPasswordMock).toHaveBeenCalledWith('NewPass1!')
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
  })

  it('sends verification email and returns 201 when not throttled', async () => {
    isEmailServiceEnabledMock.mockReturnValue(true)

    const response = await POST(buildRequest({ ...baseBody, password: 'NewPass1!' }))
    const body = await response.json()

    expect(response.status).toBe(201)
    expect(body).toEqual({
      message: 'Registration successful. Please verify your email.',
      needsVerification: true,
      email: 'newuser@example.com',
    })
    expect(prismaMock.pendingRegistration.upsert).toHaveBeenCalledTimes(1)
    expect(sendEmailVerificationEmailMock).toHaveBeenCalledTimes(1)
  })

  it('returns 429 with Retry-After on 6th request with no email and no database write', async () => {
    isEmailServiceEnabledMock.mockReturnValue(true)
    const email = 'newuser@example.com'

    for (let i = 0; i < 5; i++) {
      const r = await POST(buildRequest({ ...baseBody, password: 'NewPass1!' }))
      expect(r.status).toBe(201)
    }

    const throttled = await POST(buildRequest({ ...baseBody, password: 'NewPass1!' }))
    const body = await throttled.json()

    expect(throttled.status).toBe(429)
    expect(throttled.headers.get('retry-after')).not.toBeNull()
    expect(Number(throttled.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(body).toEqual({
      error:
        'Too many requests for this email address. Please try again later or contact support@dhreamarket.com.',
    })
    expect(prismaMock.pendingRegistration.upsert).toHaveBeenCalledTimes(5)
    expect(sendEmailVerificationEmailMock).toHaveBeenCalledTimes(5)
  })

  it('leaves a different address unaffected for the verify purpose', async () => {
    isEmailServiceEnabledMock.mockReturnValue(true)
    const email = 'newuser@example.com'

    for (let i = 0; i < 5; i++) await POST(buildRequest({ ...baseBody, password: 'NewPass1!' }))
    expect(shouldSendAuthEmail('verify', email).allowed).toBe(false)

    const response = await POST(buildRequest({ ...baseBody, email: 'other@example.com', password: 'NewPass1!' }))
    expect(response.status).toBe(201)
    expect(prismaMock.pendingRegistration.upsert).toHaveBeenCalledTimes(6)
  })

  it('rejects a foreign origin with 403 and no database or email call', async () => {
    const response = await POST(
      buildRequest({ ...baseBody, password: 'NewPass1!' }, { origin: 'https://evil.com' })
    )
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
    expect(sendEmailVerificationEmailMock).not.toHaveBeenCalled()
  })

  it('allows a same-origin request', async () => {
    const response = await POST(
      buildRequest({ ...baseBody, password: 'NewPass1!' }, { origin: 'https://www.dhreamarket.com' })
    )
    const body = await response.json()
    expect(response.status).toBe(201)
    expect(body.message).toBe('Registration successful')
  })
})
