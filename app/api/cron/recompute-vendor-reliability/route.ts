import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import {
  recomputeAllStoreReliability,
  recomputeStoreReliability,
} from '@/lib/booking/reliability'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function safeEqual(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a)
    const bufB = Buffer.from(b)
    if (bufA.length !== bufB.length) return false
    return crypto.timingSafeEqual(bufA, bufB)
  } catch {
    return false
  }
}

export async function POST(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret) {
    console.error('[Recompute Vendor Reliability] CRON_SECRET is not set')
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
  }

  const authHeader = request.headers.get('authorization') || ''
  const token = authHeader.replace('Bearer ', '').trim()
  if (!safeEqual(token, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { searchParams } = new URL(request.url)
  const storeId = searchParams.get('storeId') || undefined

  try {
    const now = new Date()
    if (storeId) {
      const metrics = await recomputeStoreReliability(storeId, now)
      return NextResponse.json({
        ok: true,
        storeId,
        sampleSize: metrics.sampleSize,
        newProvider: metrics.newProvider,
        acceptanceRate: metrics.acceptanceRate,
        onTimeRate: metrics.onTimeRate,
        completionRate: metrics.completionRate,
        noShowRate: metrics.noShowRate,
        cancellationRate: metrics.cancellationRate,
        medianResponseMins: metrics.medianResponseMins,
        repeatClientRate: metrics.repeatClientRate,
        checkInsCounted: metrics.checkInsCounted,
        updatedAt: metrics.updatedAt,
      })
    }

    const { count } = await recomputeAllStoreReliability(now)
    return NextResponse.json({ ok: true, count, updatedAt: now })
  } catch (error) {
    console.error('[Recompute Vendor Reliability] Cron job failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
