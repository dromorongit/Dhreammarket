import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { isVendorOnboarded } from '@/lib/onboarding'
import { getVendorDeductionSummary } from '@/lib/ledger/vendor-deductions'
import { decimalToNumber } from '@/lib/booking/types'

export const dynamic = 'force-dynamic'

// Get the current vendor's payouts
export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    // Check if vendor has completed onboarding (store and category)
    const isOnboarded = await isVendorOnboarded(payload.userId)
    if (!isOnboarded) {
      return NextResponse.json({ error: 'Complete store setup to view payouts' }, { status: 403 })
    }

    // Get vendor's store
    const store = await getPrisma().store.findUnique({
      where: { userId: payload.userId },
    })

    if (!store) {
      return NextResponse.json({
        payouts: [],
        summary: {
          totalPaid: 0,
          totalPending: 0,
          totalProcessing: 0,
        },
        availableBalance: 0,
        openDeductions: [],
        totalOpenDeductions: 0,
      })
    }

    // Get query parameters for filtering
    const { searchParams } = new URL(request.url)
    const status = searchParams.get('status')
    const limit = parseInt(searchParams.get('limit') || '50')
    const offset = parseInt(searchParams.get('offset') || '0')

    // Build where clause - only show payouts for this vendor's store
    const where: any = { storeId: store.id }
    if (status) where.status = status

    // Get payouts
    const payouts = await getPrisma().vendorPayout.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset
    })

    // Get total count for pagination
    const total = await getPrisma().vendorPayout.count({ where })

    // Calculate summary
    const allPayouts = await getPrisma().vendorPayout.findMany({
      where: { storeId: store.id }
    })

    const summary = {
      totalPaid: allPayouts.filter((p: { status: string; amount: number }) => p.status === 'PAID').reduce((sum: number, p: { amount: number }) => sum + p.amount, 0),
      totalPending: allPayouts.filter((p: { status: string; amount: number }) => p.status === 'PENDING').reduce((sum: number, p: { amount: number }) => sum + p.amount, 0),
      totalProcessing: allPayouts.filter((p: { status: string; amount: number }) => p.status === 'PROCESSING').reduce((sum: number, p: { amount: number }) => sum + p.amount, 0),
    }

    const summaryDed = await getVendorDeductionSummary(getPrisma(), store.id)

    // Attach the bookings included in each payout (read-only).
    const allBookingIds = Array.from(
      new Set(payouts.flatMap((p: { bookingIds?: string[] }) => p.bookingIds || []))
    )
    let bookingsById: Record<string, any> = {}
    if (allBookingIds.length > 0) {
      const bookings = await getPrisma().booking.findMany({
        where: { id: { in: allBookingIds } },
        select: {
          id: true, serviceId: true, startAt: true, totalAmount: true, currency: true,
          status: true, guestName: true, guestPhone: true,
          service: { select: { id: true, title: true } },
          customer: { select: { id: true, profile: { select: { firstName: true, lastName: true } } } },
        },
      })
      for (const b of bookings) {
        bookingsById[b.id] = {
          id: b.id,
          serviceTitle: b.service?.title,
          startAt: b.startAt,
          totalAmount: decimalToNumber(b.totalAmount),
          currency: b.currency,
          status: b.status,
          guestName: b.guestName,
          guestPhone: b.guestPhone,
          customerName: b.customer
            ? [(b.customer.profile?.firstName ?? ''), (b.customer.profile?.lastName ?? '')]
                .filter(Boolean)
                .join(' ') || null
            : null,
        }
      }
    }

    const payoutsWithBookings = payouts.map((p: { bookingIds?: string[] }) => ({
      ...p,
      bookings: (p.bookingIds || []).map((id) => bookingsById[id]).filter(Boolean),
    }))

    return NextResponse.json({
      payouts: payoutsWithBookings,
      summary,
      pagination: {
        total,
        limit,
        offset,
        hasMore: offset + limit < total
      },
      availableBalance: summaryDed.available,
      openDeductions: summaryDed.deductions,
      totalOpenDeductions: summaryDed.totalDeductions,
      mode: summaryDed.mode,
    })
  } catch (error) {
    console.error('Error fetching vendor payouts:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}