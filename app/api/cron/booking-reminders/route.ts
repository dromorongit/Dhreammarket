import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { getPrisma } from '@/lib/prisma'
import { sendBookingReminderNotification } from '@/lib/booking/notify'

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
    console.error('[Booking Reminders] CRON_SECRET is not set')
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
  }

  const authHeader = request.headers.get('authorization') || ''
  const token = authHeader.replace('Bearer ', '').trim()
  if (!safeEqual(token, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const now = new Date()
    const windowEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000)

    const bookings = await getPrisma().booking.findMany({
      where: {
        status: 'CONFIRMED',
        startAt: { gte: now, lte: windowEnd },
      },
      include: {
        slot: { select: { service: { select: { title: true } } } },
        customer: { select: { id: true } },
        vendor: { select: { id: true } },
      },
    })

    let sent = 0
    let skipped = 0

    for (const booking of bookings) {
      if (booking.status === 'CANCELLED') {
        skipped += 1
        continue
      }

      const serviceTitle = booking.slot?.service?.title || 'service'
      const customerId = booking.customerId ?? null
      const vendorId = booking.vendorId

      await sendBookingReminderNotification(booking.id, customerId, vendorId, serviceTitle, booking.startAt, booking.createdAt)
      sent += 1
    }

    return NextResponse.json({ ok: true, sent, skipped, total: bookings.length })
  } catch (error) {
    console.error('[Booking Reminders] Cron job failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
