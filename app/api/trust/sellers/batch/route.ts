import { NextRequest, NextResponse } from 'next/server'
import { isTrustProfileEnabled } from '@/lib/feature-flags'
import { getCachedSellerTrustProfile } from '@/lib/trust/cached-profile'
import { composeProfile } from '@/lib/trust/metrics'
import { rehydrateProfileInput } from '@/lib/trust/rehydrate'
import { rateLimit } from '@/lib/rate-limit'
import type { SellerTrustProfile } from '@/lib/trust/types'

export const dynamic = 'force-dynamic'

const STORE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/

function parseStoreIds(request: NextRequest): string[] {
  const repeated = request.nextUrl.searchParams.getAll('storeIds')
    .flatMap((value) => value.split(',').map((id) => id.trim()).filter(Boolean))
  const single = request.nextUrl.searchParams.get('storeId')
  const ids = single ? [...repeated, single] : repeated
  return [...new Set(ids)]
}

export async function GET(request: NextRequest) {
  if (!isTrustProfileEnabled()) {
    return NextResponse.json({}, { status: 404 })
  }

  const rl = rateLimit('search')(request)
  if (!rl.success) return rl.response

  const storeIds = parseStoreIds(request).filter((id) => STORE_ID_PATTERN.test(id))
  if (storeIds.length > 50) {
    return NextResponse.json({ error: 'Too many storeIds. Maximum is 50.' }, { status: 400 })
  }
  const results: Record<string, SellerTrustProfile | null> = {}

  await Promise.all(
    storeIds.map(async (storeId) => {
      try {
        const result = await getCachedSellerTrustProfile(storeId)
        results[storeId] = result.found ? composeProfile(rehydrateProfileInput(result.data)) : null
      } catch {
        results[storeId] = null
      }
    })
  )

  return NextResponse.json(results)
}
