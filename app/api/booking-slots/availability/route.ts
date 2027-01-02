import { NextRequest, NextResponse } from 'next/server'
import { PerformanceLogger } from '@/lib/performance'
import { getAvailableSlots } from '@/lib/booking'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const rateLimitCheck = rateLimit('booking-availability')(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    const url = new URL(request.url)
    const serviceId = url.searchParams.get('serviceId')
    const fromDate = url.searchParams.get('fromDate')
    const toDate = url.searchParams.get('toDate')

    if (!serviceId) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'serviceId is required' }, { status: 400 })
    }

    const from = fromDate ? new Date(fromDate) : new Date()
    const to = toDate ? new Date(toDate) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)

    if (isNaN(from.getTime()) || isNaN(to.getTime())) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid date format' }, { status: 400 })
    }

    if (from > to) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'fromDate must be before toDate' }, { status: 400 })
    }

    const slots = await getAvailableSlots(serviceId, from, to, perf)

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()

    return NextResponse.json({ slots })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching available slots:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}