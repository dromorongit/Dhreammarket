import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { createAuditLog } from '@/lib/audit-log'

export const dynamic = 'force-dynamic'

function isCommitConflict(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as { code?: string }).code
  return code === 'P40001' || code === 'P2034'
}

class NotFoundError extends Error {}
class AlreadyPaidError extends Error {}
class TerminalStatusError extends Error {}

interface RouteParams {
  params: { id: string }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const rateLimitCheck = rateLimit('admin-orders')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  try {
    const admin = await requireAdmin()
    if (admin instanceof NextResponse) {
      return admin
    }

    const { id } = await params
    let body: Record<string, unknown>
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const reference = typeof body.reference === 'string' ? body.reference.trim() : undefined
    const note = typeof body.note === 'string' ? body.note.trim() : undefined

    if (!reference) {
      return NextResponse.json({ error: 'Reference is required' }, { status: 400 })
    }

    const payout = await getPrisma().vendorPayout.findUnique({ where: { id } })
    if (!payout) {
      return NextResponse.json({ error: 'Payout not found' }, { status: 404 })
    }

    const isBookingPayout = Array.isArray(payout.bookingIds) && payout.bookingIds.length > 0
    if (!isBookingPayout) {
      return NextResponse.json({ error: 'This endpoint is for booking payouts only' }, { status: 400 })
    }

    if (payout.status === 'PAID') {
      return NextResponse.json({ error: 'Payout is already marked as paid' }, { status: 409 })
    }

    if (payout.status === 'CANCELLED' || payout.status === 'FAILED') {
      return NextResponse.json({ error: 'Payout cannot be marked paid' }, { status: 409 })
    }

    let updated: any
    try {
      updated = await getPrisma().$transaction(async (tx) => {
        const current = await tx.vendorPayout.findUnique({ where: { id } })
        if (!current) {
          throw new NotFoundError()
        }
        if (current.status === 'PAID') {
          throw new AlreadyPaidError()
        }
        if (current.status === 'CANCELLED' || current.status === 'FAILED') {
          throw new TerminalStatusError()
        }
        return tx.vendorPayout.update({
          where: { id },
          data: {
            status: 'PAID',
            reference,
            note: note ?? current.note,
            paidBy: admin.userId,
            paidAt: new Date(),
          },
        })
      }, { isolationLevel: 'Serializable' })
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: 'Payout not found' }, { status: 404 })
      }
      if (error instanceof AlreadyPaidError) {
        return NextResponse.json({ error: 'Payout is already marked as paid' }, { status: 409 })
      }
      if (error instanceof TerminalStatusError) {
        return NextResponse.json({ error: 'Payout cannot be marked paid' }, { status: 409 })
      }
      if (isCommitConflict(error)) {
        return NextResponse.json({ error: 'Payout is already marked as paid' }, { status: 409 })
      }
      console.error('Admin payout pay error:', error)
      return NextResponse.json({ error: 'Failed to mark payout as paid' }, { status: 500 })
    }

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'PAYOUT_STATUS_UPDATED',
      entityType: 'VENDOR_PAYOUT_METHOD',
      entityId: payout.id,
      beforeData: { status: payout.status, paidBy: payout.paidBy, paidAt: payout.paidAt },
      afterData: { status: 'PAID', reference, paidBy: admin.userId, paidAt: new Date(), note },
    })

    return NextResponse.json({
      message: 'Payout marked as paid',
      payout: {
        id: updated.id,
        status: updated.status,
        reference: updated.reference,
        paidBy: updated.paidBy,
        paidAt: updated.paidAt,
        note: updated.note,
      },
    })
  } catch (error) {
    console.error('Admin payout pay error:', error)
    return NextResponse.json({ error: 'Failed to mark payout as paid' }, { status: 500 })
  }
}
