import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { randomUUID } from 'crypto'
import { expireHolds, vendorTimeout, sendBookingReminders, stuckNudge } from '@/lib/booking/cron'
import { generateAllSlots } from '@/lib/booking/slot-generator'
import { recomputeAllStoreReliability } from '@/lib/booking/reliability'
import { getVendorResponseHours } from '@/lib/feature-flags'
import { writeStatusHistory } from '@/lib/booking/bookings'
import { ActorTypeValue } from '@/lib/booking/state-machine'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const PAGE_SIZE = 100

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
    console.error('[Booking Tick] CRON_SECRET is not set')
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
  }

  const authHeader = request.headers.get('authorization') || ''
  const token = authHeader.replace('Bearer ', '').trim()
  if (!safeEqual(token, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const url = new URL(request.url)
  const scope = url.searchParams.get('scope')

  const results: Record<string, unknown> = {}

  // Step 1: expire holds
  try {
    results.expireHolds = await expireHolds()
  } catch (error) {
    results.expireHolds = { error: error instanceof Error ? error.message : String(error) }
  }

  // Step 2: vendor timeout
  try {
    results.vendorTimeout = await vendorTimeout()
  } catch (error) {
    results.vendorTimeout = { error: error instanceof Error ? error.message : String(error) }
  }

  // Step 3: reminders (24h customer reminder; once-only via reminderSentAt)
  try {
    results.reminders = await sendBookingReminders()
  } catch (error) {
    results.reminders = { error: error instanceof Error ? error.message : String(error) }
  }

  // Step 4: stuck nudge (notify only, no status change; once-only via stuckNudgeAt)
  try {
    results.stuckNudge = await stuckNudge()
  } catch (error) {
    results.stuckNudge = { error: error instanceof Error ? error.message : String(error) }
  }

  if (scope === 'daily') {
    // Step 5: generate slots (idempotent: unique index + P2002 skip)
    try {
      const slots = await generateAllSlots({ daysAhead: 30 })
      results.generateSlots = {
        ok: true,
        totalCreated: slots.totalCreated,
        totalSkipped: slots.totalSkipped,
        servicesProcessed: slots.results.length,
      }
    } catch (error) {
      results.generateSlots = { error: error instanceof Error ? error.message : String(error) }
    }

    // Step 6: recompute vendor reliability
    try {
      const { count } = await recomputeAllStoreReliability(new Date())
      results.reliability = { ok: true, count, updatedAt: new Date() }
    } catch (error) {
      results.reliability = { error: error instanceof Error ? error.message : String(error) }
    }
  }

  return NextResponse.json({ ok: true, scope: scope ?? 'default', ...results })
}
