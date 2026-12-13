import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const verifyTokenMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: verifyTokenMock,
}))

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
  session: { updateMany: vi.fn() },
  $transaction: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => prismaMock),
}))

const verifyPasswordMock = vi.hoisted(() => vi.fn())
const hashPasswordMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth', () => ({
  verifyPassword: verifyPasswordMock,
  hashPassword: hashPasswordMock,
}))

const validatePasswordMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/password-validation', () => ({
  validatePassword: validatePasswordMock,
}))

const rateLimitMock = vi.hoisted(() => ({
  rateLimit: vi.fn(() => () => ({ success: true })),
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: rateLimitMock.rateLimit,
}))

const emailMock = vi.hoisted(() => ({
  sendPasswordChangedEmail: vi.fn(),
}))
vi.mock('@/lib/email', () => ({
  sendPasswordChangedEmail: emailMock.sendPasswordChangedEmail,
}))

const featureMock = vi.hoisted(() => ({
  isEmailServiceEnabled: vi.fn(() => false),
}))
vi.mock('@/lib/feature-flags', () => ({
  isEmailServiceEnabled: featureMock.isEmailServiceEnabled,
}))

const auditMock = vi.hoisted(() => ({
  createAuditLog: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/audit-log', () => ({
  createAuditLog: auditMock.createAuditLog,
}))

import { getPrisma } from '@/lib/prisma'
import { POST } from '@/app/api/account/change-password/route'
const mockGetPrisma = vi.mocked(getPrisma)

const mockGetPrismaFn = mockGetPrisma as unknown as ReturnType<typeof vi.fn>

function buildRequest(body: unknown, token = 'token_cur', headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/account/change-password', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: `token=${token}`,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPrismaFn.mockReturnValue(prismaMock as any)
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock))
  prismaMock.user.findUnique.mockResolvedValue({
    id: 'user_1',
    email: 'user@example.com',
    password: 'hash_cur',
    profile: {},
  })
  verifyTokenMock.mockResolvedValue({
    authenticated: true,
    userId: 'user_1',
    role: 'CUSTOMER',
    sessionId: 'sess_cur',
  })
  verifyPasswordMock.mockImplementation(async (candidate: string) => candidate === 'cur')
  hashPasswordMock.mockResolvedValue('hashed_new')
  validatePasswordMock.mockReturnValue(null)
  prismaMock.user.update.mockResolvedValue({ id: 'user_1' })
  prismaMock.session.updateMany.mockResolvedValue({ count: 1 })
  emailMock.sendPasswordChangedEmail.mockResolvedValue({ success: true })
})

describe('POST /api/account/change-password', () => {
  it('updates password and expires other sessions while keeping the current session', async () => {
    const response = await POST(
      buildRequest({ currentPassword: 'cur', newPassword: 'NewPass1!', confirmNewPassword: 'NewPass1!' })
    )

    expect(response.status).toBe(200)
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: 'user_1' },
      data: { password: 'hashed_new' },
    })
    expect(prismaMock.session.updateMany).toHaveBeenCalledWith({
      where: {
        userId: 'user_1',
        isExpired: false,
        sessionId: { not: 'sess_cur' },
      },
      data: { isExpired: true, expiredAt: expect.any(Date) },
    })
  })

  it('changes nothing when the current password is wrong', async () => {
    verifyPasswordMock.mockResolvedValue(false)

    const response = await POST(
      buildRequest({ currentPassword: 'wrong', newPassword: 'NewPass1!', confirmNewPassword: 'NewPass1!' })
    )
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body.error).toBe('Current password is incorrect')
    expect(prismaMock.user.update).not.toHaveBeenCalled()
    expect(prismaMock.session.updateMany).not.toHaveBeenCalled()
  })

  it('returns 401 when not authenticated', async () => {
    verifyTokenMock.mockResolvedValue({ authenticated: false, reason: 'session_expired' })

    const response = await POST(
      buildRequest({ currentPassword: 'cur', newPassword: 'NewPass1!', confirmNewPassword: 'NewPass1!' })
    )

    expect(response.status).toBe(401)
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
  })

  it('rejects a foreign origin with 403 and no database or email call', async () => {
    const response = await POST(
      buildRequest(
        { currentPassword: 'cur', newPassword: 'NewPass1!', confirmNewPassword: 'NewPass1!' },
        'token_cur',
        { origin: 'https://evil.com' }
      )
    )
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
    expect(prismaMock.user.update).not.toHaveBeenCalled()
    expect(prismaMock.session.updateMany).not.toHaveBeenCalled()
    expect(emailMock.sendPasswordChangedEmail).not.toHaveBeenCalled()
  })

  it('allows a same-origin request', async () => {
    const response = await POST(
      buildRequest(
        { currentPassword: 'cur', newPassword: 'NewPass1!', confirmNewPassword: 'NewPass1!' },
        'token_cur',
        { origin: 'https://www.dhreamarket.com' }
      )
    )
    expect(response.status).toBe(200)
    expect(prismaMock.user.update).toHaveBeenCalledTimes(1)
  })
})
