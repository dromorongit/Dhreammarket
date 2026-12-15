import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { SellerTrustStrip, fetchSellerTrustProfile, resetSellerTrustProfileCacheForTests } from './SellerTrustStrip'
import type { SellerTrustProfile } from '@/lib/trust/types'

const reactDomServer = require('react-dom/server')

let fetchMock: ReturnType<typeof vi.fn>
let consoleErrorSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  resetSellerTrustProfileCacheForTests()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  consoleErrorSpy.mockRestore()
})

function makeProfile(overrides?: Partial<SellerTrustProfile>): SellerTrustProfile {
  const base: SellerTrustProfile = {
    identity: { status: 'VERIFIED' },
    tenure: { daysOnPlatform: 42 },
    orders: { completed: 10, lifetimeCompleted: 20 },
    fulfilment: { state: 'OK', counts: { numerator: 9, denominator: 10 }, value: { percentage: 90 } },
    cancellation: { state: 'OK', counts: { numerator: 1, denominator: 10 }, value: { percentage: 10 } },
    delivery: { state: 'OK', counts: { numerator: 8, denominator: 10 }, value: { onTimePercentage: 80, medianDays: 2 } },
    responseRate: { state: 'OK', counts: { numerator: 9, denominator: 10 }, value: { percentage: 90 } },
    sellerFaultReturns: { state: 'SUPPRESSED', band: 'fewer than 5' } as any,
    ratings: { state: 'OK', counts: { numerator: 5, denominator: 5 }, value: { average: 4.5, count: 5 } },
    computedAt: new Date('2025-01-01T00:00:00Z'),
    window: { rollingDays: 90, from: new Date('2024-10-03T00:00:00Z'), to: new Date('2025-01-01T00:00:00Z') },
  }
  return { ...base, ...(overrides ?? {}) }
}

describe('SellerTrustStrip', () => {
  it('renders verification status, fulfilment, completed orders and tenure', () => {
    const html = reactDomServer.renderToString(React.createElement(SellerTrustStrip, { storeId: 'store-1', profile: makeProfile() }))
    expect(html).toContain('Verified seller')
    expect(html).toContain('Fulfilment 90%')
    expect(html).toContain('20 completed orders')
    expect(html).toContain('42 days on platform')
  })

  it('links to /vendor/[id]/trust', () => {
    const html = reactDomServer.renderToString(React.createElement(SellerTrustStrip, { storeId: 'store-1', profile: makeProfile() }))
    expect(html).toContain('href="/vendor/store-1/trust"')
  })

  it('hides fulfilment when INSUFFICIENT_DATA', () => {
    const profile = makeProfile({
      fulfilment: { state: 'INSUFFICIENT_DATA', counts: { numerator: 0, denominator: 2 } },
      orders: { completed: 2, lifetimeCompleted: 2 },
    })
    const html = reactDomServer.renderToString(React.createElement(SellerTrustStrip, { storeId: 'store-1', profile }))
    expect(html).toContain('Verified seller')
    expect(html).not.toContain('Fulfilment')
    expect(html).toContain('2 completed orders')
  })

  it('hides fulfilment when SUPPRESSED', () => {
    const profile = makeProfile({
      fulfilment: { state: 'SUPPRESSED' as any, counts: { numerator: 0, denominator: 0 } },
      orders: { completed: 5, lifetimeCompleted: 5 },
    })
    const html = reactDomServer.renderToString(React.createElement(SellerTrustStrip, { storeId: 'store-1', profile }))
    expect(html).not.toContain('Fulfilment')
  })

  it('renders unverified label', () => {
    const profile = makeProfile({ identity: { status: 'UNVERIFIED' } })
    const html = reactDomServer.renderToString(React.createElement(SellerTrustStrip, { storeId: 'store-1', profile }))
    expect(html).toContain('Unverified seller')
  })

  it('renders nothing when no profile and not loading', () => {
    const html = reactDomServer.renderToString(React.createElement(SellerTrustStrip, {}))
    expect(html).toBe('')
  })

  it('renders nothing when profile is explicitly null', () => {
    const html = reactDomServer.renderToString(React.createElement(SellerTrustStrip, { storeId: 'store-1', profile: null }))
    expect(html).toBe('')
  })
})

describe('fetchSellerTrustProfile', () => {
  it('resolves null on 404 (flag off) and logs nothing', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }))
    const result = await fetchSellerTrustProfile('store-1')
    expect(result).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/trust/sellers/store-1')
    expect(consoleErrorSpy).not.toHaveBeenCalled()
  })

  it('rejects on non-404 errors', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }))
    await expect(fetchSellerTrustProfile('store-1')).rejects.toThrow()
  })

  it('resolves the profile on 200', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(makeProfile()), { status: 200, headers: { 'content-type': 'application/json' } }))
    const result = await fetchSellerTrustProfile('store-1')
    expect(result?.identity.status).toBe('VERIFIED')
    expect(result?.orders.lifetimeCompleted).toBe(20)
  })

  it('deduplicates concurrent requests for the same storeId', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(makeProfile()), { status: 200, headers: { 'content-type': 'application/json' } }))
    const [a, b, c] = await Promise.all([
      fetchSellerTrustProfile('store-cache-1'),
      fetchSellerTrustProfile('store-cache-1'),
      fetchSellerTrustProfile('store-cache-1'),
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a?.identity.status).toBe('VERIFIED')
    expect(b?.identity.status).toBe('VERIFIED')
    expect(c).toEqual(a)
  })

  it('serves cached results without refetching', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(makeProfile()), { status: 200, headers: { 'content-type': 'application/json' } }))
    await fetchSellerTrustProfile('store-cache-2')
    fetchMock.mockClear()
    const result = await fetchSellerTrustProfile('store-cache-2')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result?.identity.status).toBe('VERIFIED')
  })
})
