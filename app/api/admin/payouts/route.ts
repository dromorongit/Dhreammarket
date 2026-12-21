import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { getPayoutEligibleBookings, pesewasToGhsDisplay } from '@/lib/booking/payouts'
import { createAuditLog } from '@/lib/audit-log'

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
    const status = searchParams.get('status')
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50')))
    const skip = (page - 1) * limit

    const where: Record<string, unknown> = {}
    if (vendorId) where.vendorId = vendorId
    if (status && ['PENDING', 'PROCESSING', 'PAID', 'HELD', 'FAILED', 'CANCELLED'].includes(status)) {
      where.status = status
    }

    const [payouts, total] = await Promise.all([
      getPrisma().vendorPayout.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          vendor: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
          store: { select: { id: true, name: true } },
          payoutItems: { select: { id: true, amount: true } },
        },
      }),
      getPrisma().vendorPayout.count({ where }),
    ])

    return NextResponse.json({
      payouts: payouts.map((p) => ({
        id: p.id,
        vendorId: p.vendorId,
        storeId: p.storeId,
        amount: p.amount,
        status: p.status,
        reference: p.reference,
        note: p.note,
        bookingIds: p.bookingIds,
        paidAt: p.paidAt,
        paidBy: p.paidBy,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        vendor: p.vendor,
        store: p.store,
        itemCount: p.payoutItems.length,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    })
  } catch (error) {
    console.error('Admin payouts list error:', error)
    return NextResponse.json({ error: 'Failed to fetch payouts' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const rateLimitCheck = rateLimit('admin-orders')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  try {
    const admin = await requireAdmin()
    if (admin instanceof NextResponse) {
      return admin
    }

    let body: Record<string, unknown>
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const vendorId = typeof body.vendorId === 'string' ? body.vendorId : undefined
    const bookingIds = Array.isArray(body.bookingIds) ? body.bookingIds.filter((b) => typeof b === 'string') : []
    const note = typeof body.note === 'string' ? body.note.trim() : undefined

    if (!vendorId) {
      return NextResponse.json({ error: 'vendorId is required' }, { status: 400 })
    }
    if (bookingIds.length === 0) {
      return NextResponse.json({ error: 'bookingIds is required' }, { status: 400 })
    }

    // A booking can be in only one payout: reject any booking already assigned.
    const alreadyInPayout = await getPrisma().vendorPayout.findFirst({
      where: {
        bookingIds: { hasSome: bookingIds },
        status: { not: 'CANCELLED' },
      },
      select: { id: true, bookingIds: true, status: true },
    })
    if (alreadyInPayout) {
      return NextResponse.json(
        { error: 'One or more bookings are already part of another payout', existing: alreadyInPayout },
        { status: 409 }
      )
    }

    const eligible = await getPayoutEligibleBookings(vendorId)
    const eligibleById = new Map(eligible.map((b) => [b.id, b]))

    const toPayout: Array<{ id: string; payoutPesewas: number; storeId: string }> = []
    let totalPesewas = 0
    for (const bookingId of bookingIds) {
      const b = eligibleById.get(bookingId)
      if (!b) {
        return NextResponse.json(
          { error: `Booking ${bookingId} is not payout-eligible` },
          { status: 409 }
        )
      }
      toPayout.push(b)
      totalPesewas += b.payoutPesewas
    }

    const storeId = toPayout[0].storeId

    const payout = await getPrisma().vendorPayout.create({
      data: {
        vendorId,
        storeId,
        amount: pesewasToGhsDisplay(totalPesewas),
        status: 'PENDING',
        bookingIds,
        note,
      },
      include: {
        vendor: { select: { id: true, email: true } },
        store: { select: { id: true, name: true } },
      },
    })

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'PAYOUT_CREATED',
      entityType: 'VENDOR_PAYOUT_METHOD',
      entityId: payout.id,
      afterData: { vendorId, storeId, bookingIds, amount: payout.amount, note },
    })

    return NextResponse.json({
      message: 'Payout batch created',
      payout: {
        id: payout.id,
        vendorId: payout.vendorId,
        storeId: payout.storeId,
        amount: payout.amount,
        status: payout.status,
        bookingIds: payout.bookingIds,
        note: payout.note,
        createdAt: payout.createdAt,
      },
      totalPesewas,
    })
  } catch (error) {
    console.error('Admin payout create error:', error)
    return NextResponse.json({ error: 'Failed to create payout' }, { status: 500 })
  }
}
