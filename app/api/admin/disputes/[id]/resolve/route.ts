import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { findTransitionRule, getActorFromRole } from '@/lib/booking/state-machine'
import { refundBookingPayment } from '@/lib/booking/payments'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { createAuditLog } from '@/lib/audit-log'
import { logError } from '@/lib/logger'
import { computePreview, toPesewas } from '@/lib/dispute-resolution'
import { randomUUID } from 'crypto'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string }
}

type DisputeOutcome = 'CUSTOMER' | 'VENDOR' | 'SPLIT'

// A claim locks a dispute for this long before another resolution may take it over.
const CLAIM_TTL_MS = 10 * 60 * 1000

interface StoredIntent {
  outcome: DisputeOutcome
  amount?: number
  percent?: number
  targetRefundPesewas: number
  notes: string
  claimedAt: string
  claimToken: string
}

interface AdminNotesPayload {
  notes: string
  intent?: StoredIntent
}

function parseAdminNotes(raw: string | null): AdminNotesPayload {
  if (!raw) {
    return { notes: '', intent: undefined }
  }
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // New format: { notes, intent: { ... } } - keeps existing notes alongside the intent.
      if (parsed.intent && typeof parsed.intent === 'object' && !Array.isArray(parsed.intent)) {
        return {
          notes: typeof parsed.notes === 'string' ? parsed.notes : '',
          intent: parsed.intent as StoredIntent,
        }
      }
      // Legacy format: the stored intent itself ({ outcome, targetRefundPesewas, ... }).
      if (typeof parsed.outcome === 'string' || typeof parsed.targetRefundPesewas === 'number') {
        return { notes: '', intent: parsed as StoredIntent }
      }
      return { notes: typeof parsed.notes === 'string' ? parsed.notes : '', intent: undefined }
    }
    return { notes: raw, intent: undefined }
  } catch {
    return { notes: raw, intent: undefined }
  }
}

function isClaimExpired(intent: StoredIntent): boolean {
  const claimedAt = new Date(intent.claimedAt).getTime()
  return !Number.isFinite(claimedAt) || Date.now() - claimedAt > CLAIM_TTL_MS
}

function paymentRemaining(amount: unknown, refundedAmount: unknown): number {
  return toPesewas(Number(amount)) - toPesewas(Number(refundedAmount ?? 0))
}

async function releaseClaim(id: string): Promise<void> {
  await getPrisma()
    .bookingDispute.update({
      where: { id },
      data: { status: 'OPEN' },
    })
    .catch(() => {
      // Best-effort release; the dispute may already be resolved.
    })
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const rateLimitCheck = rateLimit('admin-orders')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  let id: string
  try {
    ;({ id } = await params)
  } catch {
    return NextResponse.json({ error: 'Invalid dispute id' }, { status: 400 })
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

    const outcomeRaw = body.outcome
    const notes = typeof body.notes === 'string' ? body.notes.trim() : undefined
    const amount = typeof body.amount === 'number' ? body.amount : undefined
    const percent = typeof body.percent === 'number' ? body.percent : undefined
    const claimToken =
      typeof body.claimToken === 'string' && body.claimToken.length > 0 ? body.claimToken : randomUUID()

    if (!outcomeRaw || !['CUSTOMER', 'VENDOR', 'SPLIT'].includes(outcomeRaw as DisputeOutcome)) {
      return NextResponse.json({ error: 'Valid outcome is required' }, { status: 400 })
    }
    const outcome: DisputeOutcome = outcomeRaw as DisputeOutcome
    if (!notes) {
      return NextResponse.json({ error: 'Notes are required' }, { status: 400 })
    }
    if (outcome === 'SPLIT' && amount === undefined && percent === undefined) {
      return NextResponse.json({ error: 'amount or percent is required for a split outcome' }, { status: 400 })
    }
    if (percent !== undefined && (percent < 0 || percent > 100)) {
      return NextResponse.json({ error: 'percent must be between 0 and 100' }, { status: 400 })
    }
    if (outcome === 'SPLIT' && amount !== undefined && amount <= 0) {
      return NextResponse.json({ error: 'amount must be greater than 0' }, { status: 400 })
    }

    const dispute = await getPrisma().bookingDispute.findUnique({
      where: { id },
      include: {
        booking: {
          include: {
            customer: { select: { id: true, email: true } },
            vendor: { select: { id: true, email: true } },
            payments: {
              select: {
                id: true,
                status: true,
                amount: true,
                currency: true,
                paystackRef: true,
                refundedAmount: true,
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    })

    if (!dispute) {
      return NextResponse.json({ error: 'Dispute not found' }, { status: 404 })
    }

    const booking = dispute.booking
    if (booking.status !== 'DISPUTED') {
      return NextResponse.json({ error: `Booking is not in dispute (status ${booking.status})` }, { status: 409 })
    }

    if (dispute.status !== 'OPEN' && dispute.status !== 'UNDER_REVIEW') {
      return NextResponse.json({ error: 'Dispute has already been resolved' }, { status: 409 })
    }

    const actorType = getActorFromRole(admin.role)

    let targetStatus: 'REFUNDED' | 'COMPLETED'
    if (outcome === 'CUSTOMER') {
      targetStatus = 'REFUNDED'
    } else {
      targetStatus = 'COMPLETED'
    }

    const rule = findTransitionRule('DISPUTED', targetStatus, actorType)
    if (!rule) {
      return NextResponse.json({ error: `Transition DISPUTED -> ${targetStatus} not allowed for admin` }, { status: 409 })
    }

    const paidPayments = booking.payments.filter((p) => p.status === 'PAID')
    const totalRemaining = paidPayments.reduce((sum, p) => sum + paymentRemaining(p.amount, p.refundedAmount), 0)

    const { notes: existingNotes, intent: storedIntent } = parseAdminNotes(dispute.adminNotes)

    let targetRefundPesewas: number
    let intent: StoredIntent
    let claimed = false

    if (storedIntent) {
      // Resume / retry of a stored attempt: reject any mismatch without changing anything.
      if (storedIntent.outcome !== outcome) {
        return NextResponse.json({ error: 'Outcome does not match the original resolve attempt' }, { status: 400 })
      }
      if (storedIntent.amount !== amount || storedIntent.percent !== percent) {
        return NextResponse.json({ error: 'Amount or percent does not match the original resolve attempt' }, { status: 400 })
      }
      targetRefundPesewas = storedIntent.targetRefundPesewas

      if (dispute.status === 'OPEN') {
        // Re-claim a released dispute that still carries our stored intent.
        const claimResult = await getPrisma().bookingDispute.updateMany({
          where: { id, status: 'OPEN' },
          data: {
            status: 'UNDER_REVIEW',
            adminNotes: JSON.stringify({ notes: existingNotes, intent: { ...storedIntent, notes, claimToken } }),
          },
        })
        claimed = claimResult.count === 1
        intent = { ...storedIntent, notes, claimToken }
      } else if (isClaimExpired(storedIntent)) {
        // Take over an expired claim with an atomic compare on the previous value.
        const previous = JSON.stringify({ notes: existingNotes, intent: storedIntent })
        const claimResult = await getPrisma().bookingDispute.updateMany({
          where: { id, status: 'UNDER_REVIEW', adminNotes: previous },
          data: {
            adminNotes: JSON.stringify({ notes: existingNotes, intent: { ...storedIntent, notes, claimToken } }),
          },
        })
        claimed = claimResult.count === 1
        intent = { ...storedIntent, notes, claimToken }
      } else if (storedIntent.claimToken === claimToken) {
        // The token owner resumes an unexpired claim.
        claimed = true
        intent = { ...storedIntent, notes }
      } else {
        return NextResponse.json({ error: 'Dispute is already being resolved by another attempt' }, { status: 409 })
      }
    } else {
      // Fresh claim: compute the target, then lock the dispute.
      const preview = computePreview({
        outcome,
        amount,
        percent,
        totalRemainingPesewas: totalRemaining,
      })
      targetRefundPesewas = preview.refundToCustomerPesewas

      if (outcome === 'SPLIT' && amount !== undefined && toPesewas(amount) > totalRemaining) {
        return NextResponse.json({ error: 'amount exceeds refundable amount' }, { status: 400 })
      }

      intent = {
        outcome,
        amount,
        percent,
        targetRefundPesewas,
        notes,
        claimedAt: new Date().toISOString(),
        claimToken,
      }

      if (dispute.status === 'OPEN') {
        const claimResult = await getPrisma().bookingDispute.updateMany({
          where: { id, status: 'OPEN' },
          data: {
            status: 'UNDER_REVIEW',
            adminNotes: JSON.stringify({ notes: existingNotes, intent }),
          },
        })
        claimed = claimResult.count === 1
      } else {
        // UNDER_REVIEW with no stored intent: a fresh admin may take it over.
        const claimResult = await getPrisma().bookingDispute.updateMany({
          where: { id, status: 'UNDER_REVIEW' },
          data: {
            adminNotes: JSON.stringify({ notes: existingNotes, intent }),
          },
        })
        claimed = claimResult.count === 1
      }
    }

    if (!claimed) {
      return NextResponse.json({ error: 'Dispute is already being resolved or has been resolved' }, { status: 409 })
    }

    // Re-read current payment state after claiming.
    const claimedDispute = await getPrisma().bookingDispute.findUnique({
      where: { id },
      include: {
        booking: {
          include: {
            payments: {
              select: {
                id: true,
                status: true,
                amount: true,
                currency: true,
                paystackRef: true,
                refundedAmount: true,
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    })

    if (!claimedDispute) {
      await releaseClaim(id)
      return NextResponse.json({ error: 'Dispute not found after claim' }, { status: 404 })
    }

    const claimedBooking = claimedDispute.booking
    const paidPaymentsCurrent = claimedBooking.payments.filter((p) => p.status === 'PAID')
    const alreadyRefunded = paidPaymentsCurrent.reduce(
      (sum, p) => sum + toPesewas(Number(p.refundedAmount ?? 0)),
      0
    )
    let refundLeft = targetRefundPesewas - alreadyRefunded
    if (refundLeft < 0) refundLeft = 0

    const refundResults: {
      paymentId: string
      amountPesewas: number
      online: boolean
      success: boolean
      error?: string
    }[] = []

    if (refundLeft > 0) {
      for (const entry of paidPaymentsCurrent) {
        if (refundLeft <= 0) break
        const amountPesewas = Math.min(paymentRemaining(entry.amount, entry.refundedAmount), refundLeft)
        if (amountPesewas <= 0) continue
        const online = !!entry.paystackRef
        const result = await refundBookingPayment(
          entry.id,
          amountPesewas,
          `Dispute resolved: ${outcome} - ${notes}`,
          undefined,
          !online
        )
        refundResults.push({
          paymentId: entry.id,
          amountPesewas,
          online,
          success: result.success,
          error: result.error,
        })
        if (result.success) {
          refundLeft -= amountPesewas
        }
      }
    }

    const complete =
      refundLeft === 0 && (refundResults.length === 0 || refundResults.every((r) => r.success))

    if (!complete) {
      await releaseClaim(id)
      return NextResponse.json(
        {
          error: 'Refund incomplete; booking remains in dispute',
          refunded: targetRefundPesewas - refundLeft,
          target: targetRefundPesewas,
          refunds: refundResults,
        },
        { status: 409 }
      )
    }

    // Full target refunded: resolve booking and dispute, then clear the stored intent.
    const now = new Date()
    const updateData: Record<string, unknown> = {
      status: targetStatus,
      adminNotes: notes,
      resolution: outcome,
      resolvedAt: now,
    }
    if (targetStatus === 'COMPLETED' && !claimedBooking.completedAt) {
      updateData.completedAt = now
    }
    if (targetStatus === 'REFUNDED') {
      updateData.refundedAt = now
    }

    const updatedBooking = await getPrisma().booking.update({
      where: { id: claimedBooking.id },
      data: updateData,
      include: {
        customer: { select: { id: true, email: true } },
        vendor: { select: { id: true, email: true } },
      },
    })

    await getPrisma().bookingStatusHistory.create({
      data: {
        bookingId: claimedBooking.id,
        status: targetStatus,
        changedBy: admin.userId,
        actorType,
        notes: `Dispute resolved: ${outcome}. ${notes}`,
        metadata: {
          outcome,
          totalRefundPesewas: targetRefundPesewas,
          refunds: refundResults,
          disputeId: dispute.id,
        },
      },
    })

    await getPrisma().bookingDispute.update({
      where: { id },
      data: {
        status: outcome === 'CUSTOMER' ? 'RESOLVED_CUSTOMER' : outcome === 'VENDOR' ? 'RESOLVED_VENDOR' : 'RESOLVED_SPLIT',
        adminNotes: notes,
        resolution: outcome,
        resolvedAt: now,
        description: null,
      },
    })

    if (claimedBooking.customerId) {
      await createNotification(
        claimedBooking.customerId,
        NotificationType.DISPUTE_RESOLVED,
        'Dispute Resolved',
        `Your dispute for booking "${claimedBooking.id}" has been resolved: ${outcome}. ${notes}`
      )
    }
    if (claimedBooking.vendorId) {
      await createNotification(
        claimedBooking.vendorId,
        NotificationType.DISPUTE_RESOLVED,
        'Dispute Resolved',
        `The dispute for booking "${claimedBooking.id}" has been resolved: ${outcome}. ${notes}`
      )
    }

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'DISPUTE_RESOLVED',
      entityType: 'BOOKING',
      entityId: claimedBooking.id,
      beforeData: { status: booking.status, disputeStatus: dispute.status },
      afterData: { status: targetStatus, outcome, totalRefundPesewas: targetRefundPesewas, notes },
    })

    return NextResponse.json({
      message: 'Dispute resolved',
      disputeId: id,
      outcome,
      targetStatus,
      totalRefundPesewas: targetRefundPesewas,
      refunded: targetRefundPesewas,
      target: targetRefundPesewas,
      refunds: refundResults,
      booking: updatedBooking,
    })
  } catch (error) {
    // Unlock the dispute so a retry can continue; never roll back a Paystack refund record.
    await releaseClaim(id).catch(() => {
      // ignore
    })
    logError('Dispute resolution failed', error)
    return NextResponse.json({ error: 'Failed to resolve dispute' }, { status: 500 })
  }
}
