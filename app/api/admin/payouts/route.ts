import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { getPayoutEligibleBookings, pesewasToGhsDisplay } from '@/lib/booking/payouts'
import { createAuditLog } from '@/lib/audit-log'

export const dynamic = 'force-dynamic'

function isCommitConflict(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as { code?: string }).code
  return code === 'P40001' || code === 'P2034'
}

class AlreadyInPayoutError extends Error {
  constructor(public existing: { id: string; bookingIds: string[]; status: string }) {
    super('One or more bookings are already part of another payout')
  }
}

class NotEligibleError extends Error {
  constructor(public bookingId: string) {
    super(`Booking ${bookingId} is not payout-eligible`)
  }
}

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
    const kind = searchParams.get('kind')
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50')))
    const skip = (page - 1) * limit

    const where: Record<string, unknown> = {}
    if (vendorId) where.vendorId = vendorId
    if (status && ['PENDING', 'PROCESSING', 'PAID', 'HELD', 'FAILED', 'CANCELLED'].includes(status)) {
      where.status = status
    }

    // Fetch every payout matching the base where so the kind filter (which must
    // treat NULL or empty bookingIds as order payouts) is applied before
    // pagination. Totals are computed on the filtered set so pagination stays
    // correct.
    const allPayouts = await getPrisma().vendorPayout.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        vendor: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
        store: { select: { id: true, name: true } },
        payoutItems: { select: { id: true, amount: true } },
      },
    })

    const isBookingPayout = (p: any) => Array.isArray(p.bookingIds) && p.bookingIds.length > 0
    const filtered =
      kind === 'booking'
        ? allPayouts.filter(isBookingPayout)
        : kind === 'order'
          ? allPayouts.filter((p) => !isBookingPayout(p))
          : allPayouts

    const total = filtered.length
    const payouts = filtered.slice(skip, skip + limit)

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

    // A booking can be in only one payout. The check and the create run in one
    // serializable transaction so two simultaneous requests for the same booking
    // cannot both succeed: the loser's commit is aborted and it receives 409.
    let payout: any
    let totalPesewas = 0
    let storeId: string
    try {
      ;({ payout, totalPesewas, storeId } = await getPrisma().$transaction(async (tx) => {
        const alreadyInPayout = await tx.vendorPayout.findFirst({
          where: {
            bookingIds: { hasSome: bookingIds },
            status: { notIn: ['CANCELLED', 'FAILED'] },
          },
          select: { id: true, bookingIds: true, status: true },
        })
        if (alreadyInPayout) {
          throw new AlreadyInPayoutError(alreadyInPayout)
        }

        const eligible = await getPayoutEligibleBookings(vendorId, tx)
        const eligibleById = new Map(eligible.map((b) => [b.id, b]))

        const toPayout: Array<{ id: string; payoutPesewas: number; storeId: string }> = []
        totalPesewas = 0
        for (const bookingId of bookingIds) {
          const b = eligibleById.get(bookingId)
          if (!b) {
            throw new NotEligibleError(bookingId)
          }
          toPayout.push(b)
          totalPesewas += b.payoutPesewas
        }

        const storeId = toPayout[0].storeId

        const created = await tx.vendorPayout.create({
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

        return { payout: created, totalPesewas, storeId }
      }, { isolationLevel: 'Serializable' }))
    } catch (error) {
      if (error instanceof AlreadyInPayoutError) {
        return NextResponse.json(
          { error: 'One or more bookings are already part of another payout', existing: error.existing },
          { status: 409 }
        )
      }
      if (error instanceof NotEligibleError) {
        return NextResponse.json({ error: `Booking ${error.bookingId} is not payout-eligible` }, { status: 409 })
      }
      if (isCommitConflict(error)) {
        return NextResponse.json({ error: 'One or more bookings are already part of another payout' }, { status: 409 })
      }
      console.error('Admin payout create error:', error)
      return NextResponse.json({ error: 'Failed to create payout' }, { status: 500 })
    }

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
