import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { isVendorOnboarded } from '@/lib/onboarding'
import { aggregateClients, type ClientBooking } from '@/lib/vendor/clients'

export const dynamic = 'force-dynamic'

/**
 * GET /api/vendor/clients
 *
 * Read-only client list aggregated from the vendor's bookings. Clients are
 * grouped by normalized phone so guests (walk-in / WhatsApp) who book again
 * appear as a single client, matched to any customer record sharing the phone.
 *
 * Query params: page, limit, search
 *
 * Each client: id (stable key), name, phone, visits, last visit, total spent,
 * no-shows.
 *
 * Auth: VENDOR / ADMIN / SUPER_ADMIN with completed store setup.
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
      return NextResponse.json({ error: 'Complete store setup to view clients' }, { status: 403 })
    }

    const store = await getPrisma().store.findUnique({
      where: { userId: payload.userId },
      select: { id: true },
    })
    if (!store) {
      return NextResponse.json({ clients: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } })
    }

    const { searchParams } = new URL(request.url)
    const page = Math.max(parseInt(searchParams.get('page') || '1', 10), 1)
    const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '20', 10), 1), 100)
    const search = (searchParams.get('search') || '').trim()

    const bookings = await getPrisma().booking.findMany({
      where: { storeId: store.id },
      orderBy: { startAt: 'desc' },
      select: {
        id: true, status: true, totalAmount: true, currency: true, startAt: true,
        guestName: true, guestPhone: true,
        customer: { select: { id: true, profile: { select: { firstName: true, lastName: true, phone: true } } } },
      },
    })

    const clients = aggregateClients(bookings as unknown as ClientBooking[])

    let filtered = clients
    if (search) {
      const s = search.toLowerCase()
      filtered = clients.filter(
        (c) =>
          c.name.toLowerCase().includes(s) ||
          c.phone.toLowerCase().includes(s) ||
          (c.rawPhone ?? '').toLowerCase().includes(s)
      )
    }

    const total = filtered.length
    const slice = filtered.slice((page - 1) * limit, (page - 1) * limit + limit)

    return NextResponse.json({
      clients: slice,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    })
  } catch (error) {
    console.error('Error fetching vendor clients:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
