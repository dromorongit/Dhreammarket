import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/cron/generate-slots/route'

const mocks = vi.hoisted(() => ({
  generateAllSlots: vi.fn(),
}))

vi.mock('@/lib/booking/slot-generator', () => ({
  generateAllSlots: mocks.generateAllSlots,
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

function resetMocks() {
  vi.clearAllMocks()
}

function buildRequest(authHeader: string | null, url = 'http://localhost/api/cron/generate-slots'): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('authorization', authHeader)
  }
  return new NextRequest(url, { headers })
}

describe('Generate Slots Cron', () => {
  beforeEach(() => {
    resetMocks()
    process.env.CRON_SECRET = 'correct-secret'
    mocks.generateAllSlots.mockResolvedValue({
      totalCreated: 10,
      totalSkipped: 2,
      results: [
        { serviceId: 'service_1', slotsCreated: 5, slotsSkipped: 1, errors: [] },
        { serviceId: 'service_2', slotsCreated: 5, slotsSkipped: 1, errors: [] },
      ],
    })
  })

  it('returns 500 when CRON_SECRET is not set', async () => {
    const original = process.env.CRON_SECRET
    delete process.env.CRON_SECRET

    const response = await POST(buildRequest('Bearer any-token'))
    const body = await response.json()

    expect(response.status).toBe(500)
    expect(body.error).toBe('Server misconfigured')

    if (original !== undefined) {
      process.env.CRON_SECRET = original
    }
  })

  it('returns 401 when Bearer token does not match', async () => {
    const response = await POST(buildRequest('Bearer wrong-token'))
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 200 and runs generation when authorized', async () => {
    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.totalCreated).toBe(10)
    expect(body.totalSkipped).toBe(2)
    expect(mocks.generateAllSlots).toHaveBeenCalledWith({ daysAhead: 30, serviceId: undefined }, expect.any(Object))
  })

  it('passes daysAhead and serviceId from query params', async () => {
    const url = 'http://localhost/api/cron/generate-slots?daysAhead=60&serviceId=service_1'
    const response = await POST(buildRequest('Bearer correct-secret', url))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.generateAllSlots).toHaveBeenCalledWith({ daysAhead: 60, serviceId: 'service_1' }, expect.any(Object))
  })

  it('returns 401 when no authorization header is sent', async () => {
    const response = await POST(buildRequest(null))
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('handles errors from generateAllSlots', async () => {
    mocks.generateAllSlots.mockRejectedValue(new Error('Database error'))

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()

    expect(response.status).toBe(500)
    expect(body.error).toBe('Internal server error')
  })
})