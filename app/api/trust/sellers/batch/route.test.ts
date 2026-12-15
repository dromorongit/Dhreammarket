import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/feature-flags', () => ({
  isTrustProfileEnabled: vi.fn(() => true),
}))
vi.mock('@/lib/trust/cached-profile', () => ({
  getCachedSellerTrustProfile: vi.fn(),
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => () => ({ success: true })),
}))

import { isTrustProfileEnabled } from '@/lib/feature-flags'
import { getCachedSellerTrustProfile } from '@/lib/trust/cached-profile'
import { rateLimit } from '@/lib/rate-limit'

const flagsMock = isTrustProfileEnabled as unknown as ReturnType<typeof vi.fn>
const cachedMock = getCachedSellerTrustProfile as unknown as ReturnType<typeof vi.fn>
const rateLimitMock = rateLimit as unknown as ReturnType<typeof vi.fn>

function makeRequest(storeIds: string[]): NextRequest {
  const url = new URL('http://localhost/api/trust/sellers/batch')
  for (const id of storeIds) url.searchParams.append('storeIds', id)
  return new NextRequest(url)
}

describe('trust sellers batch route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rateLimitMock.mockReturnValue(() => ({ success: true }))
    cachedMock.mockResolvedValue({ found: false })
  })

  it('flag off returns 404 and zero db calls', async () => {
    flagsMock.mockReturnValue(false)
    const { GET } = await import('@/app/api/trust/sellers/batch/route')
    const res = await GET(makeRequest(['store-1']))
    expect(res.status).toBe(404)
    expect(cachedMock).not.toHaveBeenCalled()
  })

  it('applies search rate limiting', async () => {
    flagsMock.mockReturnValue(true)
    const { GET } = await import('@/app/api/trust/sellers/batch/route')
    await GET(makeRequest(['store-1']))
    expect(rateLimitMock).toHaveBeenCalledWith('search')
  })

  it('dedupes storeIds', async () => {
    flagsMock.mockReturnValue(true)
    const { GET } = await import('@/app/api/trust/sellers/batch/route')
    await GET(makeRequest(['store-1', 'store-1', 'store-2']))
    expect(cachedMock).toHaveBeenCalledTimes(2)
    expect(cachedMock).toHaveBeenCalledWith('store-1')
    expect(cachedMock).toHaveBeenCalledWith('store-2')
  })

  it('filters invalid storeIds silently', async () => {
    flagsMock.mockReturnValue(true)
    const { GET } = await import('@/app/api/trust/sellers/batch/route')
    await GET(makeRequest(['store-1', 'bad id!', 'store_2']))
    expect(cachedMock).toHaveBeenCalledTimes(2)
    expect(cachedMock).toHaveBeenCalledWith('store-1')
    expect(cachedMock).toHaveBeenCalledWith('store_2')
  })

  it('returns 400 when more than 50 storeIds', async () => {
    flagsMock.mockReturnValue(true)
    const { GET } = await import('@/app/api/trust/sellers/batch/route')
    const ids = Array.from({ length: 51 }, (_, i) => `store-${i}`)
    const res = await GET(makeRequest(ids))
    expect(res.status).toBe(400)
    expect(cachedMock).not.toHaveBeenCalled()
  })

  it('allows exactly 50 storeIds', async () => {
    flagsMock.mockReturnValue(true)
    const { GET } = await import('@/app/api/trust/sellers/batch/route')
    const ids = Array.from({ length: 50 }, (_, i) => `store-${i}`)
    const res = await GET(makeRequest(ids))
    expect(res.status).toBe(200)
    expect(cachedMock).toHaveBeenCalledTimes(50)
  })

  it('returns 200 with results for valid storeIds', async () => {
    flagsMock.mockReturnValue(true)
    cachedMock.mockResolvedValue({
      found: true,
      data: {
        verificationStatus: 'VERIFIED',
        storeCreatedAt: '2024-01-01T00:00:00.000Z',
        firstSaleAt: '2024-02-01T00:00:00.000Z',
        verifiedSince: '2024-03-01T00:00:00.000Z',
        now: '2025-01-01T00:00:00.000Z',
        windowDays: 90,
        completedInWindow: 10,
        completedLifetime: 20,
        vendorCancelledInWindow: 1,
        deliveries: [],
        responseSamples: [],
        deliveryPolicyDays: 3,
        sellerFaultReturnsInWindow: 0,
        reviewCount: 5,
        reviewSum: 25,
      },
    })
    const { GET } = await import('@/app/api/trust/sellers/batch/route')
    const res = await GET(makeRequest(['store-1', 'store-2']))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body['store-1']).not.toBeNull()
    expect(body['store-2']).not.toBeNull()
  })

  it('returns null for not-found storeIds', async () => {
    flagsMock.mockReturnValue(true)
    cachedMock.mockResolvedValue({ found: false })
    const { GET } = await import('@/app/api/trust/sellers/batch/route')
    const res = await GET(makeRequest(['missing-store']))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body['missing-store']).toBeNull()
  })
})
