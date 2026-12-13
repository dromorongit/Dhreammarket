import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const cookiesMock = {
  get: vi.fn(),
}
vi.mock('next/headers', () => ({ cookies: () => cookiesMock }))

const verifyTokenMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: verifyTokenMock,
}))

const createAuditLogMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/audit-log', () => ({
  createAuditLog: createAuditLogMock,
}))

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  session: { updateMany: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => prismaMock),
}))

import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { createAuditLog } from '@/lib/audit-log'
import { POST } from '@/app/api/account/logout-all/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockVerifyToken = vi.mocked(verifyToken)
const mockCreateAuditLog = vi.mocked(createAuditLog)

function buildRequest(body: unknown = undefined, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/account/logout-all', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPrisma.mockReturnValue(prismaMock as any)
  ;(cookiesMock.get as ReturnType<typeof vi.fn>).mockReturnValue({ value: 'token_123' })
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'user_1', role: 'USER', sessionId: 'sess_1' })
  prismaMock.user.findUnique.mockResolvedValue({ id: 'user_1' })
  prismaMock.session.updateMany.mockResolvedValue({ count: 0 })
  mockCreateAuditLog.mockResolvedValue(undefined)
})

describe('POST /api/account/logout-all', () => {
  it('rejects a foreign origin with 403 and no database or auth call', async () => {
    const response = await POST(buildRequest(undefined, { origin: 'https://evil.com' }))
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(mockVerifyToken).not.toHaveBeenCalled()
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
    expect(prismaMock.session.updateMany).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
  })

  it('rejects sec-fetch-site cross-site with 403', async () => {
    const response = await POST(buildRequest(undefined, { 'sec-fetch-site': 'cross-site' }))
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(mockVerifyToken).not.toHaveBeenCalled()
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
    expect(prismaMock.session.updateMany).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
  })

  it('allows a same-origin request and reaches the handler', async () => {
    const response = await POST(buildRequest(undefined, { origin: 'https://www.dhreamarket.com' }))
    expect(response.status).not.toBe(403)
  })

  it('allows a request with no Origin and no Sec-Fetch-Site', async () => {
    const response = await POST(buildRequest(undefined))
    expect(response.status).not.toBe(403)
  })
})
