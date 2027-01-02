import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { isVendorOnboarded } from '@/lib/onboarding'
import { findClient, type ClientBooking } from '@/lib/vendor/clients'
import { decimalToNumber } from '@/lib/booking/types'

export const dynamic = 'force-dynamic'

/**
 * GET /api/vendor/clients/[clientId]
 *
 * Read-only client detail with full booking history. `clientId` is the stable
 * client key from the clients list (normalized phone, `customer:<id>`, or
 * `booking:<id>`).
 *
 * Returns the client summary plus their bookings (service, date, status,
 * amount, payments) ordered by start date descending.
 *
 * Auth: VENDOR / ADMIN / SUPER_ADMIN with completed store setup.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { clientId: string } }
) {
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
      return NextResponse.json({ error: 'Complete store setup to view clients' }, { status: 403 })
    }

    const store = await getPrisma().store.findUnique({
      where: { userId: payload.userId },
      select: { id: true },
    })
    if (!store) {
      return NextResponse.json({ error: 'Store not found' }, { status: 404 })
    }

    const clientId = params.clientId

    const bookings = await getPrisma().booking.findMany({
      where: { storeId: store.id },
      orderBy: { startAt: 'desc' },
      select: {
        id: true, status: true, totalAmount: true, currency: true, startAt: true, endAt: true,
        guestName: true, guestPhone: true, source: true, confirmedAt: true, completedAt: true,
        noShowAt: true, cancelledAt: true,
        service: { select: { id: true, title: true, slug: true } },
        customer: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true, phone: true } } } },
        payments: { select: { id: true, amount: true, status: true, method: true, reference: true, paidAt: true }, orderBy: { createdAt: 'desc' } },
      },
    })

    const result = findClient(bookings as unknown as ClientBooking[], clientId)
    if (!result) {
      return NextResponse.json({ error: 'Client not found' }, { status: 404 })
    }

    return NextResponse.json({
      client: result.summary,
      bookings: result.bookings.map((b) => ({
        id: b.id,
        service: b.service,
        source: b.source,
        status: b.status,
        totalAmount: decimalToNumber(b.totalAmount),
        currency: b.currency,
        startAt: b.startAt,
        endAt: b.endAt,
        confirmedAt: b.confirmedAt,
        completedAt: b.completedAt,
        noShowAt: b.noShowAt,
        cancelledAt: b.cancelledAt,
        guestName: b.guestName,
        guestPhone: b.guestPhone,
        customer: b.customer,
        payments: b.payments.map((p) => ({
          id: p.id,
          amount: decimalToNumber(p.amount),
          status: p.status,
          method: p.method,
          reference: p.reference,
          paidAt: p.paidAt,
        })),
      })),
    })
  } catch (error) {
    console.error('Error fetching vendor client detail:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
