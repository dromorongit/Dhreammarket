'use client'

import Link from 'next/link'
import React, { useEffect, useState } from 'react'
import type { SellerTrustProfile } from '@/lib/trust/types'

interface SellerTrustStripProps {
  storeId: string
  profile?: SellerTrustProfile | null
  className?: string
}

function isHiddenSignal(signal: { state: string } | null | undefined): boolean {
  if (!signal) return true
  return signal.state === 'INSUFFICIENT_DATA' || signal.state === 'SUPPRESSED'
}

// Client-side request cache so multiple strips for the same store (e.g.
// marketplace cards) share a single fetch instead of one fetch per card.
const CACHE_TTL_MS = 60_000
const profileResultCache = new Map<string, { profile: SellerTrustProfile | null; expiry: number }>()
const inflightProfileRequests = new Map<string, Promise<SellerTrustProfile | null>>()

function getCachedProfile(storeId: string): SellerTrustProfile | null | undefined {
  const entry = profileResultCache.get(storeId)
  if (!entry) return undefined
  if (Date.now() >= entry.expiry) {
    profileResultCache.delete(storeId)
    return undefined
  }
  return entry.profile
}

function setCachedProfile(storeId: string, profile: SellerTrustProfile | null) {
  profileResultCache.set(storeId, { profile, expiry: Date.now() + CACHE_TTL_MS })
}

export function resetSellerTrustProfileCacheForTests() {
  profileResultCache.clear()
  inflightProfileRequests.clear()
}

export async function fetchSellerTrustProfile(storeId: string): Promise<SellerTrustProfile | null> {
  const cached = getCachedProfile(storeId)
  if (cached !== undefined) return cached

  const inFlight = inflightProfileRequests.get(storeId)
  if (inFlight) return inFlight

  const promise = (async () => {
    try {
      const res = await fetch(`/api/trust/sellers/${encodeURIComponent(storeId)}`)
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`trust fetch failed: ${res.status}`)
      return (await res.json()) as SellerTrustProfile
    } finally {
      inflightProfileRequests.delete(storeId)
    }
  })()

  inflightProfileRequests.set(storeId, promise)
  const profile = await promise
  setCachedProfile(storeId, profile)
  return profile
}

export function SellerTrustStrip({ storeId, profile, className }: SellerTrustStripProps) {
  const [data, setData] = useState<SellerTrustProfile | null>(profile ?? null)
  const [isLoading, setIsLoading] = useState(profile === undefined && !!storeId)
  const [isError, setIsError] = useState(false)

  useEffect(() => {
    if (profile !== undefined) {
      setData(profile ?? null)
      setIsLoading(false)
      setIsError(false)
      return
    }
    if (!storeId) {
      setIsLoading(false)
      return
    }
    let cancelled = false
    setIsLoading(true)
    setIsError(false)

    fetchSellerTrustProfile(storeId).then((json) => {
      if (cancelled) return
      setData(json)
      setIsLoading(false)
    }).catch(() => {
      if (cancelled) return
      setIsError(true)
      setIsLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [storeId, profile])

  if (isLoading) {
    return React.createElement(
      'div',
      {
        className: `animate-pulse rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500 ${className ?? ''}`,
        'data-testid': 'seller-trust-strip-loading',
        role: 'status',
        'aria-label': 'Loading seller trust',
      },
      'Loading seller trust...'
    )
  }

  if (isError || !data) {
    return null
  }

  const verified = data.identity.status === 'VERIFIED'
  const fulfilmentHidden = isHiddenSignal(data.fulfilment)
  const fulfilmentPct = !fulfilmentHidden && data.fulfilment?.state === 'OK' && data.fulfilment.value
    ? data.fulfilment.value.percentage
    : null
  const lifetimeCompleted = data.orders?.lifetimeCompleted ?? 0
  const daysOnPlatform = data.tenure?.daysOnPlatform

  return React.createElement(
    Link,
    {
      href: `/vendor/${storeId}/trust`,
      className: `block rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs ${className ?? ''}`,
    },
    React.createElement(
      'div',
      {
        className: 'flex flex-wrap items-center gap-x-3 gap-y-1',
        'data-testid': 'seller-trust-strip',
      },
      React.createElement(
        'span',
        { className: verified ? 'font-medium text-emerald-700' : 'font-medium text-slate-600' },
        verified ? 'Verified seller' : 'Unverified seller'
      ),
      fulfilmentPct != null &&
        React.createElement('span', { className: 'text-slate-700', key: 'fulfilment' }, `Fulfilment ${fulfilmentPct.toFixed(0)}%`),
      lifetimeCompleted > 0 &&
        React.createElement(
          'span',
          { className: 'text-slate-700', key: 'orders' },
          `${lifetimeCompleted} completed order${lifetimeCompleted === 1 ? '' : 's'}`
        ),
      daysOnPlatform != null && daysOnPlatform > 0 &&
        React.createElement('span', { className: 'text-slate-500', key: 'tenure' }, `${daysOnPlatform} days on platform`)
    )
  )
}
