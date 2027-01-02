import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { generateAllSlots } from '@/lib/booking/slot-generator'
import { PerformanceLogger } from '@/lib/performance'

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
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret) {
    console.error('[Generate Slots] CRON_SECRET is not set')
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
  }

  const authHeader = request.headers.get('authorization') || ''
  const token = authHeader.replace('Bearer ', '').trim()
  if (!safeEqual(token, cronSecret)) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const url = new URL(request.url)
    const daysAhead = parseInt(url.searchParams.get('daysAhead') || '30', 10)
    const serviceId = url.searchParams.get('serviceId') || undefined

    const result = await generateAllSlots({ daysAhead, serviceId }, perf)

    perf.markPrismaEnd(prismaPerfStart)

    const response = NextResponse.json({
      ok: true,
      totalCreated: result.totalCreated,
      totalSkipped: result.totalSkipped,
      servicesProcessed: result.results.length,
      results: result.results,
    })
    perf.log()
    return response
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('[Generate Slots] Cron job failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}