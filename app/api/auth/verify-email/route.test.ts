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

const prismaMock = vi.hoisted(() => ({
  pendingRegistration: {
    findUnique: vi.fn(),
  },
  user: { findUnique: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => prismaMock),
}))

import { getPrisma } from '@/lib/prisma'
import { rateLimit } from '@/lib/rate-limit'
import { isEmailServiceEnabled } from '@/lib/feature-flags'
import { POST } from '@/app/api/auth/verify-email/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRateLimit = vi.mocked(rateLimit)
const mockIsEmailServiceEnabled = vi.mocked(isEmailServiceEnabled)

function buildRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/auth/verify-email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPrisma.mockReturnValue(prismaMock as any)
  mockIsEmailServiceEnabled.mockReturnValue(true)
  mockRateLimit.mockReturnValue(() => ({ success: true }))
  prismaMock.pendingRegistration.findUnique.mockResolvedValue(null)
})

describe('POST /api/auth/verify-email', () => {
  it('rejects a foreign origin with 403 and no database, auth or rate-limit call', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com', otp: '123456' }, { origin: 'https://evil.com' }))
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(prismaMock.pendingRegistration.findUnique).not.toHaveBeenCalled()
    expect(mockIsEmailServiceEnabled).not.toHaveBeenCalled()
    expect(mockRateLimit).not.toHaveBeenCalled()
  })

  it('rejects sec-fetch-site cross-site with 403', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com', otp: '123456' }, { 'sec-fetch-site': 'cross-site' }))
    const body = await response.json()
    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Forbidden' })
    expect(prismaMock.pendingRegistration.findUnique).not.toHaveBeenCalled()
    expect(mockIsEmailServiceEnabled).not.toHaveBeenCalled()
    expect(mockRateLimit).not.toHaveBeenCalled()
  })

  it('allows a same-origin request and reaches the handler', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com', otp: '123456' }, { origin: 'https://www.dhreamarket.com' }))
    expect(response.status).not.toBe(403)
  })

  it('allows a request with no Origin and no Sec-Fetch-Site', async () => {
    const response = await POST(buildRequest({ email: 'a@example.com', otp: '123456' }))
    expect(response.status).not.toBe(403)
  })
})
