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
const creditInfluencerSignupBonusMock = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const processReferralSignupMock = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('@/lib/auth', () => ({
  hashPassword: hashPasswordMock,
  generateToken: generateTokenMock,
}))
vi.mock('@/lib/influencer/signup-bonus', () => ({
  creditInfluencerSignupBonus: creditInfluencerSignupBonusMock,
}))
vi.mock('@/lib/loyalty/process-referral-signup', () => ({
  processReferralSignup: processReferralSignupMock,
}))

const prismaMock = vi.hoisted(() => ({
  pendingRegistration: { deleteMany: vi.fn() },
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
import { POST } from '@/app/api/auth/register/route'
const mockGetPrisma = vi.mocked(getPrisma)

function buildRequest(body: unknown) {
  return new NextRequest('http://localhost/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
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
  isEmailServiceEnabledMock.mockReturnValue(false)
  prismaMock.user.findUnique.mockResolvedValue(null)
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(prismaMock))
  prismaMock.user.create.mockResolvedValue({ id: 'user_1', email: 'newuser@example.com', role: 'CUSTOMER' })
  prismaMock.profile.create.mockResolvedValue({})
  prismaMock.session.create.mockResolvedValue({})
  creditInfluencerSignupBonusMock.mockResolvedValue(undefined)
  processReferralSignupMock.mockResolvedValue(undefined)
  generateTokenMock.mockReturnValue('token_123')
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
})
