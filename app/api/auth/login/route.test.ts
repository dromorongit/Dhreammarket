import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const verifyPasswordMock = vi.hoisted(() => vi.fn(async () => true))
const generateTokenMock = vi.hoisted(() => vi.fn(() => 'token_123'))
const emailServiceEnabledMock = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/auth', () => ({
  verifyPassword: verifyPasswordMock,
  generateToken: generateTokenMock,
}))
vi.mock('@/lib/feature-flags', () => ({
  isEmailServiceEnabled: emailServiceEnabledMock,
}))

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  session: { create: vi.fn() },
  customerLoyalty: { findUnique: vi.fn(), update: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => prismaMock),
}))

const rateLimitMock = vi.hoisted(() => ({
  rateLimit: vi.fn(() => () => ({ success: true })),
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: rateLimitMock.rateLimit,
}))

import { isLoginBlocked, clearLoginFailures } from '@/lib/login-throttle'
import { getPrisma } from '@/lib/prisma'
import { POST } from '@/app/api/auth/login/route'

const mockGetPrisma = vi.mocked(getPrisma)

function buildRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const verifiedUser = {
  id: 'user_1',
  email: 'verified@example.com',
  password: 'hashed_real',
  status: 'ACTIVE',
  isEmailVerified: true,
  role: 'ADMIN' as const,
}

const unverifiedUser = {
  id: 'user_2',
  email: 'unverified@example.com',
  password: 'hashed_real',
  status: 'ACTIVE',
  isEmailVerified: false,
  role: 'CUSTOMER' as const,
}

const emailsToClear = [
  'verified@example.com',
  'unverified@example.com',
  'unknown@example.com',
  'blocked@example.com',
  'other@example.com',
  'cleared@example.com',
  'admin@example.com',
]

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPrisma.mockReturnValue(prismaMock as any)
  verifyPasswordMock.mockResolvedValue(true)
  generateTokenMock.mockReturnValue('token_123')
  emailServiceEnabledMock.mockReturnValue(true)
  prismaMock.user.findUnique.mockResolvedValue(verifiedUser)
  prismaMock.session.create.mockResolvedValue({})
  prismaMock.customerLoyalty.findUnique.mockResolvedValue(null)
  prismaMock.customerLoyalty.update.mockResolvedValue({})
  for (const email of emailsToClear) clearLoginFailures(email)
})

afterEach(() => {
  for (const email of emailsToClear) clearLoginFailures(email)
})

describe('POST /api/auth/login', () => {
  it('missing email or password returns 400', async () => {
    const response = await POST(buildRequest({}))
    const body = await response.json()
    expect(response.status).toBe(400)
    expect(body).toEqual({ error: 'Email and password are required' })
    expect(verifyPasswordMock).not.toHaveBeenCalled()
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
  })

  it('unknown email returns 401 Invalid credentials and calls verifyPassword once against the dummy hash', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null)
    const response = await POST(buildRequest({ email: 'unknown@example.com', password: 'password' }))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body).toEqual({ error: 'Invalid credentials' })
    expect(verifyPasswordMock).toHaveBeenCalledTimes(1)
    expect(verifyPasswordMock).toHaveBeenCalledWith('password', expect.any(String))
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(1)
    expect(prismaMock.session.create).not.toHaveBeenCalled()
  })

  it('wrong password for a verified user returns 401 Invalid credentials', async () => {
    verifyPasswordMock.mockResolvedValue(false)
    const response = await POST(buildRequest({ email: 'verified@example.com', password: 'wrong' }))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body).toEqual({ error: 'Invalid credentials' })
    expect(verifyPasswordMock).toHaveBeenCalledTimes(1)
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(1)
  })

  it('wrong password for an unverified user returns the same 401 status and body', async () => {
    verifyPasswordMock.mockResolvedValue(false)
    prismaMock.user.findUnique.mockResolvedValue(unverifiedUser)
    const response = await POST(buildRequest({ email: 'unverified@example.com', password: 'wrong' }))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body).toEqual({ error: 'Invalid credentials' })
  })

  it('unknown email, wrong verified password, and wrong unverified password return identical status and body', async () => {
    verifyPasswordMock.mockResolvedValue(false)
    prismaMock.user.findUnique.mockResolvedValue(null)
    const unknown = await POST(buildRequest({ email: 'unknown@example.com', password: 'x' }))
    const unknownBody = await unknown.json()

    prismaMock.user.findUnique.mockResolvedValue(verifiedUser)
    const wrongVerified = await POST(buildRequest({ email: 'verified@example.com', password: 'x' }))
    const wrongVerifiedBody = await wrongVerified.json()

    prismaMock.user.findUnique.mockResolvedValue(unverifiedUser)
    const wrongUnverified = await POST(buildRequest({ email: 'unverified@example.com', password: 'x' }))
    const wrongUnverifiedBody = await wrongUnverified.json()

    expect(unknown.status).toBe(401)
    expect(wrongVerified.status).toBe(401)
    expect(wrongUnverified.status).toBe(401)
    expect(unknownBody).toEqual({ error: 'Invalid credentials' })
    expect(wrongVerifiedBody).toEqual({ error: 'Invalid credentials' })
    expect(wrongUnverifiedBody).toEqual({ error: 'Invalid credentials' })
    expect(prismaMock.session.create).not.toHaveBeenCalled()
  })

  it('unverified user with correct password gets needsVerification response', async () => {
    verifyPasswordMock.mockResolvedValue(true)
    prismaMock.user.findUnique.mockResolvedValue(unverifiedUser)
    const response = await POST(buildRequest({ email: 'unverified@example.com', password: 'password' }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body).toEqual({ needsVerification: true, message: 'Please verify your email before logging in' })
    expect(prismaMock.session.create).not.toHaveBeenCalled()
    expect(generateTokenMock).not.toHaveBeenCalled()
  })

  it('successful login keeps response shape and cookie', async () => {
    const adminUser = { ...verifiedUser, email: 'admin@example.com' }
    prismaMock.user.findUnique.mockResolvedValue(adminUser)
    const response = await POST(buildRequest({ email: 'admin@example.com', password: 'password' }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body).toEqual({
      message: 'Login successful',
      user: { id: 'user_1', email: 'admin@example.com', role: 'ADMIN' },
      isOnboarded: undefined,
      token: 'token_123',
    })
    expect(generateTokenMock).toHaveBeenCalledTimes(1)
    expect(prismaMock.session.create).toHaveBeenCalledTimes(1)
    expect(response.cookies.get('token')?.value).toBe('token_123')
  })

  it('after 10 failures the 11th attempt returns 429 without verifyPassword or DB lookup', async () => {
    const blockedUser = { ...verifiedUser, email: 'blocked@example.com' }
    verifyPasswordMock.mockResolvedValue(false)
    prismaMock.user.findUnique.mockResolvedValue(blockedUser)
    const verifyCallsBefore = verifyPasswordMock.mock.calls.length
    const findCallsBefore = prismaMock.user.findUnique.mock.calls.length

    for (let i = 0; i < 10; i++) {
      const response = await POST(buildRequest({ email: 'blocked@example.com', password: 'wrong' }))
      expect(response.status).toBe(401)
    }
    const response = await POST(buildRequest({ email: 'blocked@example.com', password: 'wrong' }))
    const body = await response.json()
    expect(response.status).toBe(429)
    expect(body).toEqual({ error: 'Too many login attempts. Please try again later.' })
    expect(response.headers.get('Retry-After')).toBeTruthy()
    expect(verifyPasswordMock.mock.calls.length).toBe(verifyCallsBefore + 10)
    expect(prismaMock.user.findUnique.mock.calls.length).toBe(findCallsBefore + 10)
  })

  it('a different email is not affected by another email being blocked', async () => {
    const blockedUser = { ...verifiedUser, email: 'blocked@example.com' }
    const otherUser = { ...verifiedUser, email: 'other@example.com' }
    verifyPasswordMock.mockResolvedValue(false)
    prismaMock.user.findUnique.mockResolvedValue(blockedUser)
    for (let i = 0; i < 10; i++) {
      await POST(buildRequest({ email: 'blocked@example.com', password: 'wrong' }))
    }
    expect(isLoginBlocked('blocked@example.com').blocked).toBe(true)

    prismaMock.user.findUnique.mockResolvedValue(otherUser)
    const response = await POST(buildRequest({ email: 'other@example.com', password: 'wrong' }))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body).toEqual({ error: 'Invalid credentials' })
    expect(verifyPasswordMock).toHaveBeenLastCalledWith('wrong', expect.any(String))
    expect(prismaMock.user.findUnique).toHaveBeenLastCalledWith({
      where: { email: 'other@example.com' },
      include: { profile: true, store: true },
    })
  })

  it('a correct password clears the failure counter', async () => {
    const clearedUser = { ...verifiedUser, email: 'cleared@example.com' }
    verifyPasswordMock.mockResolvedValue(false)
    prismaMock.user.findUnique.mockResolvedValue(clearedUser)
    for (let i = 0; i < 9; i++) {
      const response = await POST(buildRequest({ email: 'cleared@example.com', password: 'wrong' }))
      expect(response.status).toBe(401)
    }
    expect(isLoginBlocked('cleared@example.com').blocked).toBe(false)

    verifyPasswordMock.mockResolvedValue(true)
    const success = await POST(buildRequest({ email: 'cleared@example.com', password: 'password' }))
    expect(success.status).toBe(200)

    verifyPasswordMock.mockResolvedValue(false)
    const after = await POST(buildRequest({ email: 'cleared@example.com', password: 'wrong' }))
    expect(after.status).toBe(401)
    expect(isLoginBlocked('cleared@example.com').blocked).toBe(false)
  })

  it('rejects a foreign origin with 403 and no database or email call', async () => {
    const response = await POST(
      buildRequest({ email: 'verified@example.com', password: 'password' }, { origin: 'https://evil.com' })
    )
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
    expect(prismaMock.session.create).not.toHaveBeenCalled()
    expect(verifyPasswordMock).not.toHaveBeenCalled()
  })

  it('allows a same-origin request', async () => {
    const adminUser = { ...verifiedUser, email: 'same-origin@example.com' }
    prismaMock.user.findUnique.mockResolvedValue(adminUser)
    const response = await POST(
      buildRequest({ email: 'same-origin@example.com', password: 'password' }, { origin: 'https://www.dhreamarket.com' })
    )
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.message).toBe('Login successful')
  })
})
