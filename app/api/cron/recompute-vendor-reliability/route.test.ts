import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  recomputeAllStoreReliability: vi.fn(),
  recomputeStoreReliability: vi.fn(),
}))

vi.mock('@/lib/booking/reliability', () => ({
  recomputeAllStoreReliability: mocks.recomputeAllStoreReliability,
  recomputeStoreReliability: mocks.recomputeStoreReliability,
}))

function resetMocks() {
  vi.clearAllMocks()
}

function buildRequest(authHeader: string | null, url = 'http://localhost/api/cron/recompute-vendor-reliability'): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('authorization', authHeader)
  }
  return new NextRequest(url, { headers })
}

describe('Recompute Vendor Reliability Cron', () => {
  beforeEach(() => {
    resetMocks()
    process.env.CRON_SECRET = 'correct-secret'
    mocks.recomputeAllStoreReliability.mockResolvedValue({ count: 3 })
    mocks.recomputeStoreReliability.mockResolvedValue({
      sampleSize: 10, newProvider: true, acceptanceRate: 0.9, onTimeRate: 0.8,
      completionRate: 0.95, noShowRate: 0.05, cancellationRate: 0.02,
      medianResponseMins: 30, repeatClientRate: 0.4, checkInsCounted: 5, updatedAt: new Date(),
    })
  })

  afterEach(() => {
    delete process.env.CRON_SECRET
  })

  it('returns 500 when CRON_SECRET is not set', async () => {
    delete process.env.CRON_SECRET
    const response = await POST(buildRequest('Bearer any-token'))
    const body = await response.json()
    expect(response.status).toBe(500)
    expect(body.error).toBe('Server misconfigured')
    expect(mocks.recomputeAllStoreReliability).not.toHaveBeenCalled()
  })

  it('returns 401 when Bearer token does not match', async () => {
    const response = await POST(buildRequest('Bearer wrong-token'))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
    expect(mocks.recomputeAllStoreReliability).not.toHaveBeenCalled()
  })

  it('returns 401 when no authorization header is sent', async () => {
    const response = await POST(buildRequest(null))
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
    expect(mocks.recomputeAllStoreReliability).not.toHaveBeenCalled()
  })

  it('returns 200 when authorized (all stores)', async () => {
    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.count).toBe(3)
    expect(mocks.recomputeAllStoreReliability).toHaveBeenCalled()
  })

  it('recomputes single store when storeId query is present', async () => {
    const url = 'http://localhost/api/cron/recompute-vendor-reliability?storeId=store-1'
    const response = await POST(buildRequest('Bearer correct-secret', url))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(mocks.recomputeStoreReliability).toHaveBeenCalledWith('store-1', expect.any(Date))
  })
})

import { POST } from '@/app/api/cron/recompute-vendor-reliability/route'
