import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const cookiesMock = {
  get: vi.fn(),
}
vi.mock('next/headers', () => ({ cookies: () => cookiesMock }))

const verifyTokenEdgeMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-edge', () => ({
  verifyTokenEdge: verifyTokenEdgeMock,
}))

const validateSessionMock = vi.hoisted(() => vi.fn())
const getUserStatusMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-db', () => ({
  validateSession: validateSessionMock,
  getUserStatus: getUserStatusMock,
}))

import { verifyTokenEdge } from '@/lib/auth-edge'
import { validateSession } from '@/lib/auth-db'
import { getUserStatus } from '@/lib/auth-db'
import { POST } from '@/app/api/auth/validate-session/route'

const mockVerifyTokenEdge = vi.mocked(verifyTokenEdge)
const mockValidateSession = vi.mocked(validateSession)
const mockGetUserStatus = vi.mocked(getUserStatus)

function buildRequest(body: unknown = undefined, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/auth/validate-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(cookiesMock.get as ReturnType<typeof vi.fn>).mockReturnValue({ value: 'token_123' })
  mockVerifyTokenEdge.mockResolvedValue({ userId: 'user_1', role: 'USER', sessionId: 'sess_1' })
  mockValidateSession.mockResolvedValue({ valid: true })
  mockGetUserStatus.mockResolvedValue({ isEmailVerified: true })
})

describe('POST /api/auth/validate-session', () => {
  it('rejects a foreign origin with 403 and no database or auth call', async () => {
    const response = await POST(buildRequest(undefined, { origin: 'https://evil.com' }))
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(mockVerifyTokenEdge).not.toHaveBeenCalled()
    expect(mockValidateSession).not.toHaveBeenCalled()
    expect(mockGetUserStatus).not.toHaveBeenCalled()
  })

  it('rejects sec-fetch-site cross-site with 403', async () => {
    const response = await POST(buildRequest(undefined, { 'sec-fetch-site': 'cross-site' }))
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(mockVerifyTokenEdge).not.toHaveBeenCalled()
    expect(mockValidateSession).not.toHaveBeenCalled()
    expect(mockGetUserStatus).not.toHaveBeenCalled()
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
