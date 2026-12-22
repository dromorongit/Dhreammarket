import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { isVendorOnboarded } from '@/lib/onboarding'
import { decimalToNumber } from '@/lib/booking/types'
import { getPayoutEligibleBookings } from '@/lib/booking/payouts'
import { getDisputeWindowHours } from '@/lib/feature-flags'

export const dynamic = 'force-dynamic'

/**
 * GET /api/vendor/earnings-summary
 *
 * Read-only vendor earnings summary built from bookings (services) rather than
 * product order items.
 *
 * Summary cards:
 *   - onlinePaid:   total of online-source bookings that have a PAID payment
 *                   (money Dhream collected on the vendor's behalf).
 *   - offlineRecorded: total of walk-in / WhatsApp bookings that have a PAID
 *                   payment. These amounts were recorded by the vendor directly
 *                   and are NOT paid out by Dhream ("recorded, not paid out by
 *                   Dhream").
 *   - awaitingPayout: onlinePaid minus total already paid out (clamped at 0).
 *   - paidOut: total of vendorPayouts with status PAID for this store.
 *
 * Also returns a paginated bookings table (service, customer/guest, source,
 * amount, payment status, date) for the earnings history view.
 *
 * Auth: VENDOR / ADMIN / SUPER_ADMIN with a completed store setup.
 */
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

    if (payload.role !== 'VENDOR' && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
      return NextResponse.json({ error: 'Forbidden: vendor access required' }, { status: 403 })
    }

    const isOnboarded = await isVendorOnboarded(payload.userId)
    if (!isOnboarded) {
      return NextResponse.json({ error: 'Complete store setup to view earnings' }, { status: 403 })
    }

    const store = await getPrisma().store.findUnique({
      where: { userId: payload.userId },
      select: { id: true },
    })

    if (!store) {
      return NextResponse.json({
        summary: { onlinePaid: 0, offlineRecorded: 0, awaitingPayout: 0, paidOut: 0 },
        bookings: [],
        pagination: { page: 1, limit: 50, total: 0, totalPages: 0 },
      })
    }

    const { searchParams } = new URL(request.url)
    const page = Math.max(parseInt(searchParams.get('page') || '1', 10), 1)
    const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '50', 10), 1), 100)
    const skip = (page - 1) * limit

    const windowHours = getDisputeWindowHours()
    const windowMs = windowHours * 60 * 60 * 1000
    const cutoff = new Date(Date.now() - windowMs)

    // Bookings eligible for payout per the payout eligibility function
    // (completed, past the dispute window, no open dispute, paid online).
    const eligible = await getPayoutEligibleBookings(payload.userId)
    const awaitingPayout = eligible.reduce((sum, b) => sum + b.payoutPesewas, 0) / 100

    const [onlinePaidAgg, offlineRecordedAgg, paidOutAgg, inDisputeWindowAgg, onHoldDisputedAgg, bookings, total] = await Promise.all([
      // Money Dhream collected online for this vendor.
      getPrisma().booking.aggregate({
        where: {
          storeId: store.id,
          source: 'ONLINE',
          payments: { some: { status: 'PAID' } },
        },
        _sum: { totalAmount: true },
      }),
      // Amounts recorded directly by the vendor (walk-in / WhatsApp). Dhream
      // did not process these payments and does not pay them out.
      getPrisma().booking.aggregate({
        where: {
          storeId: store.id,
          source: { in: ['WALK_IN', 'WHATSAPP'] },
          payments: { some: { status: 'PAID' } },
        },
        _sum: { totalAmount: true },
      }),
      getPrisma().vendorPayout.aggregate({
        where: { storeId: store.id, status: 'PAID' },
        _sum: { amount: true },
      }),
      // Completed / no-show online bookings still inside the dispute window.
      getPrisma().booking.aggregate({
        where: {
          storeId: store.id,
          source: 'ONLINE',
          status: { in: ['COMPLETED', 'NO_SHOW'] },
          payments: { some: { status: 'PAID' } },
          OR: [
            { completedAt: { gt: cutoff } },
            { noShowAt: { gt: cutoff } },
          ],
        },
        _sum: { totalAmount: true },
      }),
      // Online bookings currently on hold because a dispute is open.
      getPrisma().booking.aggregate({
        where: {
          storeId: store.id,
          source: 'ONLINE',
          status: 'DISPUTED',
        },
        _sum: { totalAmount: true },
      }),
      getPrisma().booking.findMany({
        where: { storeId: store.id },
        skip,
        take: limit,
        orderBy: { startAt: 'desc' },
        include: {
          service: { select: { id: true, title: true, slug: true } },
          customer: {
            select: {
              id: true,
              email: true,
              profile: { select: { firstName: true, lastName: true, phone: true } },
            },
          },
          payments: {
            select: { id: true, amount: true, status: true, method: true, reference: true, paidAt: true },
            orderBy: { createdAt: 'desc' },
          },
        },
      }),
      getPrisma().booking.count({ where: { storeId: store.id } }),
    ])

    const onlinePaid = decimalToNumber(onlinePaidAgg._sum.totalAmount ?? 0)
    const offlineRecorded = decimalToNumber(offlineRecordedAgg._sum.totalAmount ?? 0)
    const paidOut = decimalToNumber(paidOutAgg._sum.amount ?? 0)
    const inDisputeWindow = decimalToNumber(inDisputeWindowAgg._sum.totalAmount ?? 0)
    const onHoldDisputed = decimalToNumber(onHoldDisputedAgg._sum.totalAmount ?? 0)

    return NextResponse.json({
      summary: { onlinePaid, offlineRecorded, awaitingPayout, paidOut, inDisputeWindow, onHoldDisputed },
      bookings: bookings.map((b) => ({
        id: b.id,
        service: b.service,
        customer: b.customer,
        guestName: b.guestName,
        guestPhone: b.guestPhone,
        source: b.source,
        status: b.status,
        totalAmount: decimalToNumber(b.totalAmount),
        currency: b.currency,
        startAt: b.startAt,
        payments: b.payments.map((p) => ({
          id: p.id,
          amount: decimalToNumber(p.amount),
          status: p.status,
          method: p.method,
          reference: p.reference,
          paidAt: p.paidAt,
        })),
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    })
  } catch (error) {
    console.error('Error fetching vendor earnings summary:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
