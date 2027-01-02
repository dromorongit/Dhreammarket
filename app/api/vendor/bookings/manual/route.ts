import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { createManualBooking } from '@/lib/booking/manual-booking'
import { createManualBookingSchema } from '@/lib/booking/validation'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    if (payload.role !== 'VENDOR') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden: vendor access required' }, { status: 403 })
    }

    let body: unknown
    try {
      body = await request.json()
    } catch {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    const parseResult = createManualBookingSchema.safeParse(body)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { booking, payment, error } = await createManualBooking(parseResult.data, payload.userId, perf)

    if (error) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      const status = error.startsWith('Forbidden') ? 403 : 400
      return NextResponse.json({ error }, { status })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ booking, payment }, { status: 201 })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error creating manual booking:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
