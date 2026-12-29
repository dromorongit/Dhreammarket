import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { createAuditLog } from '@/lib/audit-log'
import { autoPauseStoreIfThresholdReached, countActivePenaltiesInWindow } from '@/lib/booking/penalty-pause'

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
    const storeId = searchParams.get('storeId')
    const status = searchParams.get('status')
    const type = searchParams.get('type')
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50')))
    const skip = (page - 1) * limit

    const where: Record<string, unknown> = {}
    if (storeId) where.storeId = storeId
    if (status && ['ACTIVE', 'WAIVED'].includes(status)) where.status = status
    if (type && ['PROVIDER_NO_SHOW', 'VENDOR_CANCEL'].includes(type)) where.type = type

    const [penalties, total] = await Promise.all([
      getPrisma().vendorPenalty.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          store: { select: { id: true, name: true } },
          booking: { select: { id: true, status: true, totalAmount: true, customerId: true } },
        },
      }),
      getPrisma().vendorPenalty.count({ where }),
    ])

    const storeIds = Array.from(
      new Set(penalties.map((p) => p.storeId).filter((id): id is string => Boolean(id)))
    )
    const bookingsPausedByStore: Record<string, boolean> = {}
    await Promise.all(
      storeIds.map(async (id) => {
        const { count, threshold } = await countActivePenaltiesInWindow(id)
        bookingsPausedByStore[id] = count >= threshold
      })
    )

    return NextResponse.json({
      penalties: penalties.map((p) => ({
        ...p,
        bookingsPaused: bookingsPausedByStore[p.storeId] ?? false,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    })
  } catch (error) {
    console.error('Admin penalties list error:', error)
    return NextResponse.json({ error: 'Failed to fetch penalties' }, { status: 500 })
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

    const storeId = typeof body.storeId === 'string' ? body.storeId : undefined
    const bookingId = typeof body.bookingId === 'string' ? body.bookingId : undefined
    const type = body.type as 'PROVIDER_NO_SHOW' | 'VENDOR_CANCEL' | undefined
    const note = typeof body.note === 'string' ? body.note.trim() : undefined

    if (!storeId || !bookingId) {
      return NextResponse.json({ error: 'storeId and bookingId are required' }, { status: 400 })
    }
    if (!type || !['PROVIDER_NO_SHOW', 'VENDOR_CANCEL'].includes(type)) {
      return NextResponse.json({ error: 'Valid type is required' }, { status: 400 })
    }

    const existing = await getPrisma().vendorPenalty.findUnique({
      where: { bookingId_type: { bookingId, type } as any },
    })
    if (existing) {
      return NextResponse.json({ error: 'A penalty of this type already exists for this booking' }, { status: 409 })
    }

    const penalty = await getPrisma().vendorPenalty.create({
      data: { storeId, bookingId, type, status: 'ACTIVE', note },
      include: { store: { select: { id: true, name: true } } },
    })

    const { paused, activeCount, threshold } = await autoPauseStoreIfThresholdReached(storeId)

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'ORDER_CANCELLED',
      entityType: 'VENDOR',
      entityId: storeId,
      afterData: { action: 'apply_penalty', type, bookingId, note, activeCount, threshold, paused },
    })

    return NextResponse.json({ penalty, activeCount, threshold, paused })
  } catch (error) {
    console.error('Admin penalty apply error:', error)
    return NextResponse.json({ error: 'Failed to apply penalty' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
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

    const penaltyId = typeof body.id === 'string' ? body.id : undefined
    const action = body.action as 'waive' | 'activate' | undefined

    if (!penaltyId) {
      return NextResponse.json({ error: 'Penalty id is required' }, { status: 400 })
    }

    const penalty = await getPrisma().vendorPenalty.findUnique({ where: { id: penaltyId }, include: { store: true } })
    if (!penalty) {
      return NextResponse.json({ error: 'Penalty not found' }, { status: 404 })
    }

    if (action === 'waive') {
      await getPrisma().vendorPenalty.update({
        where: { id: penaltyId },
        data: { status: 'WAIVED' },
      })

      await createAuditLog({
        userId: admin.userId,
        userRole: admin.role,
        action: 'ORDER_CANCELLED',
        entityType: 'VENDOR',
        entityId: penalty.storeId,
        afterData: { action: 'waive_penalty', penaltyId, type: penalty.type },
      })

      return NextResponse.json({ message: 'Penalty waived' })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Admin penalty patch error:', error)
    return NextResponse.json({ error: 'Failed to update penalty' }, { status: 500 })
  }
}
