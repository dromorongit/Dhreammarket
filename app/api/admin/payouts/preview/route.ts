import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { getPayoutEligibleBookings, pesewasToGhsDisplay } from '@/lib/booking/payouts'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: {}
}

export async function GET(request: NextRequest) {
  const rateLimitCheck = rateLimit('admin-orders')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  try {
    const admin = await requireAdmin()
    if (admin instanceof NextResponse) {
      return admin
    }

    const { searchParams } = new URL(request.url)
    const vendorId = searchParams.get('vendorId')
    if (!vendorId) {
      return NextResponse.json({ error: 'vendorId is required' }, { status: 400 })
    }

    // Preview of payout-eligible bookings for a vendor: what a batch would
    // contain and the per-vendor total. No writes are made.
    const eligible = await getPayoutEligibleBookings(vendorId)
    const totalPesewas = eligible.reduce((sum, b) => sum + b.payoutPesewas, 0)

    return NextResponse.json({
      vendorId,
      bookingCount: eligible.length,
      totalPesewas,
      total: pesewasToGhsDisplay(totalPesewas),
      bookings: eligible.map((b) => ({
        id: b.id,
        storeId: b.storeId,
        vendorId: b.vendorId,
        amount: pesewasToGhsDisplay(b.payoutPesewas),
        payoutPesewas: b.payoutPesewas,
        currency: b.currency,
        completedAt: b.completedAt,
      })),
    })
  } catch (error) {
    console.error('Admin payouts preview error:', error)
    return NextResponse.json({ error: 'Failed to preview payouts' }, { status: 500 })
  }
}
