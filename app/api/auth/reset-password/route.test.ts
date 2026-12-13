import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const verifyResetTokenMock = vi.hoisted(() => vi.fn(() => true))
const hashPasswordMock = vi.hoisted(() => vi.fn())
const validatePasswordMock = vi.hoisted(() => vi.fn(() => null))
vi.mock('@/lib/auth', () => ({
  verifyResetToken: verifyResetTokenMock,
  hashPassword: hashPasswordMock,
}))
vi.mock('@/lib/password-validation', () => ({
  validatePassword: validatePasswordMock,
}))

const prismaMock = vi.hoisted(() => ({
  authToken: { findUnique: vi.fn(), update: vi.fn() },
  user: { update: vi.fn() },
  session: { updateMany: vi.fn() },
  $transaction: vi.fn(),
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

import { getPrisma } from '@/lib/prisma'
import { POST } from '@/app/api/auth/reset-password/route'
const mockGetPrisma = vi.mocked(getPrisma)
const mockGetPrismaFn = mockGetPrisma as unknown as ReturnType<typeof vi.fn>

const future = new Date(Date.now() + 1000 * 60 * 60)

const tokenRecord = (overrides: Record<string, unknown> = {}) => ({
  id: 'tok_1',
  userId: 'user_1',
  tokenType: 'PASSWORD_RESET',
  tokenHash: 'hash_tok',
  usedAt: null,
  expiresAt: future,
  user: { id: 'user_1', role: 'CUSTOMER' },
  ...overrides,
})

function buildRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/auth/reset-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPrismaFn.mockReturnValue(prismaMock as any)
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock))
  prismaMock.authToken.findUnique.mockResolvedValue(tokenRecord())
  prismaMock.user.update.mockResolvedValue({ id: 'user_1' })
  prismaMock.authToken.update.mockResolvedValue({ id: 'tok_1' })
  prismaMock.session.updateMany.mockResolvedValue({ count: 2 })
  hashPasswordMock.mockResolvedValue('hashed_new')
  verifyResetTokenMock.mockReturnValue(true)
  validatePasswordMock.mockReturnValue(null)
})

describe('POST /api/auth/reset-password', () => {
  it('updates password, marks token used, and expires all sessions in one transaction', async () => {
    const response = await POST(buildRequest({ selector: 'sel_1', token: 'secret_tok', password: 'NewPass1!' }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.message).toBe('Password reset successfully')
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
    expect(prismaMock.user.update).toHaveBeenCalledWith({
      where: { id: 'user_1' },
      data: { password: 'hashed_new' },
    })
    expect(prismaMock.authToken.update).toHaveBeenCalledWith({
      where: { id: 'tok_1' },
      data: { usedAt: expect.any(Date) },
    })
    expect(prismaMock.session.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user_1', isExpired: false },
      data: { isExpired: true, expiredAt: expect.any(Date) },
    })
    expect((prismaMock.session.updateMany.mock.calls[0][0] as Record<string, unknown>).sessionId).toBeUndefined()
  })

  it('invalid token changes nothing', async () => {
    verifyResetTokenMock.mockReturnValue(false)

    const response = await POST(buildRequest({ selector: 'sel_1', token: 'bad', password: 'NewPass1!' }))
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body.error).toBe('Invalid reset token')
    expect(prismaMock.user.update).not.toHaveBeenCalled()
    expect(prismaMock.authToken.update).not.toHaveBeenCalled()
    expect(prismaMock.session.updateMany).not.toHaveBeenCalled()
  })

  it('a failure midway leaves sessions untouched', async () => {
    prismaMock.$transaction.mockRejectedValue(new Error('db down'))

    const response = await POST(buildRequest({ selector: 'sel_1', token: 'secret_tok', password: 'NewPass1!' }))

    expect(response.status).toBe(500)
    expect(prismaMock.session.updateMany).not.toHaveBeenCalled()
  })

  it('rejects a 6-character password with the shared validator message', async () => {
    validatePasswordMock.mockReturnValue('Password must be at least 8 characters long')

    const response = await POST(buildRequest({ selector: 'sel_1', token: 'secret_tok', password: 'abc123' }))
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body).toEqual({ error: 'Password must be at least 8 characters long' })
    expect(validatePasswordMock).toHaveBeenCalledWith('abc123')
    expect(prismaMock.authToken.findUnique).not.toHaveBeenCalled()
  })

  it('a legacy-format 64-hex selector returns invalid-token 400 and never calls verifyResetToken', async () => {
    const legacySelector = 'a'.repeat(64)
    prismaMock.authToken.findUnique.mockResolvedValue(null)

    const response = await POST(buildRequest({ selector: legacySelector, token: 'secret_tok', password: 'NewPass1!' }))
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body.error).toBe('Invalid or expired reset token')
    expect(verifyResetTokenMock).not.toHaveBeenCalled()
    expect(prismaMock.user.update).not.toHaveBeenCalled()
    expect(prismaMock.session.updateMany).not.toHaveBeenCalled()
  })

  it('accepts a password meeting the change-password rule', async () => {
    validatePasswordMock.mockReturnValue(null)

    const response = await POST(buildRequest({ selector: 'sel_1', token: 'secret_tok', password: 'NewPass1!' }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(validatePasswordMock).toHaveBeenCalledWith('NewPass1!')
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
  })

  it('rejects a foreign origin with 403 and no database call', async () => {
    const response = await POST(
      buildRequest({ selector: 'sel_1', token: 'secret_tok', password: 'NewPass1!' }, { origin: 'https://evil.com' })
    )
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(prismaMock.authToken.findUnique).not.toHaveBeenCalled()
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
  })

  it('allows a same-origin request', async () => {
    const response = await POST(
      buildRequest({ selector: 'sel_1', token: 'secret_tok', password: 'NewPass1!' }, { origin: 'https://www.dhreamarket.com' })
    )
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.message).toBe('Password reset successfully')
  })
})
