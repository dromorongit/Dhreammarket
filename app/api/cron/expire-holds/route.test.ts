import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

import { getPrisma } from '@/lib/prisma'
import { POST } from '@/app/api/cron/expire-holds/route'

const mockGetPrisma = vi.mocked(getPrisma)

function resetMocks() {
  vi.clearAllMocks()
}

function buildRequest(authHeader: string | null, url = 'http://localhost/api/cron/expire-holds'): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('authorization', authHeader)
  }
  return new NextRequest(url, { headers })
}

describe('Expire Holds Cron', () => {
  beforeEach(() => {
    resetMocks()
    process.env.CRON_SECRET = 'correct-secret'
    mockGetPrisma.mockReturnValue({
      booking: {
        findMany: vi.fn(async () => []),
      },
    } as any)
    vi.useFakeTimers().setSystemTime(new Date('2026-12-21T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.CRON_SECRET
  })

  it('returns 500 when CRON_SECRET is not set', async () => {
    delete process.env.CRON_SECRET
    const response = await POST(buildRequest('Bearer any-token'))
    const body = await response.json()
    expect(response.status).toBe(500)
    expect(body.error).toBe('Server misconfigured')
  })

  it('returns 401 when Bearer token does not match', async () => {
    const response = await POST(buildRequest('Bearer wrong-token'))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 401 when no authorization header is sent', async () => {
    const response = await POST(buildRequest(null))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 200 when authorized', async () => {
    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(typeof body.expired).toBe('number')
  })
})
