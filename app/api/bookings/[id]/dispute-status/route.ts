import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit } from '@/lib/rate-limit'
import { getDisputeWindowHours, getDisputeResponseHours } from '@/lib/feature-flags'

interface RouteParams {
  params: { id: string }
}

export const dynamic = 'force-dynamic'

function nextStepsFor(status: string | null, canOpen: boolean, vendorResponded: boolean): string {
  if (canOpen) {
    return 'You can report a problem with this booking. The vendor will be notified and can respond before a decision is made.'
  }
  if (!status) {
    return 'The dispute window has passed. Please contact support if you need help.'
  }
  if (status === 'OPEN') {
    return vendorResponded
      ? 'The vendor has responded. An administrator is reviewing the dispute.'
      : 'The dispute is open and waiting for the vendor to respond.'
  }
  if (status === 'UNDER_REVIEW') {
    return 'An administrator is reviewing the dispute and will contact both parties.'
  }
  if (status === 'RESOLVED_CUSTOMER') {
    return 'The dispute was resolved in your favour. A refund has been issued.'
  }
  if (status === 'RESOLVED_VENDOR') {
    return 'The dispute was resolved in the vendor\u2019s favour. No refund is due.'
  }
  if (status === 'RESOLVED_SPLIT') {
    return 'The dispute was resolved with a split refund. You will receive a partial refund.'
  }
  if (status === 'CLOSED') {
    return 'The dispute is closed.'
  }
  return 'The dispute is being reviewed.'
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  const rateLimitCheck = rateLimit('booking-dispute')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  try {
    const { id } = await params
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    const booking = await getPrisma().booking.findUnique({
      where: { id },
      select: {
        id: true,
        customerId: true,
        vendorId: true,
        status: true,
        source: true,
        completedAt: true,
        noShowAt: true,
        disputedAt: true,
        totalAmount: true,
        currency: true,
        dispute: {
          select: {
            id: true,
            status: true,
            reason: true,
            description: true,
            vendorResponse: true,
            customerClaim: true,
            adminNotes: true,
            resolution: true,
            resolvedAt: true,
            createdAt: true,
            updatedAt: true,
            evidence: {
              select: { id: true, url: true, fileName: true, createdAt: true },
              orderBy: { createdAt: 'desc' },
            },
          },
        },
        payments: { select: { id: true, status: true, amount: true, reference: true, paystackRef: true } },
        slot: { select: { service: { select: { title: true } } } },
      },
    })

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    const isCustomer = booking.customerId === payload.userId
    const isVendor = booking.vendorId === payload.userId
    const isAdmin = payload.role === 'ADMIN' || payload.role === 'SUPER_ADMIN'

    if (!isCustomer && !isVendor && !isAdmin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const windowHours = getDisputeWindowHours()
    const windowMs = windowHours * 60 * 60 * 1000
    const referenceTime = booking.completedAt ?? booking.noShowAt
    const now = Date.now()
    const timeElapsedMs = referenceTime ? now - new Date(referenceTime).getTime() : null
    const timeRemainingMs = referenceTime ? Math.max(0, windowMs - (timeElapsedMs ?? 0)) : null

    const canOpenDispute =
      !booking.dispute &&
      ['COMPLETED', 'NO_SHOW'].includes(booking.status) &&
      timeRemainingMs !== null &&
      timeRemainingMs > 0

    const dispute = booking.dispute
    const vendorResponded = !!dispute?.vendorResponse

    let responseWindowRemainingMs: number | null = null
    if (dispute && dispute.status === 'OPEN' && dispute.createdAt) {
      const responseWindowMs = getDisputeResponseHours() * 60 * 60 * 1000
      responseWindowRemainingMs = Math.max(0, responseWindowMs - (now - new Date(dispute.createdAt).getTime()))
    }

    let status: string
    if (!dispute) {
      status = canOpenDispute ? 'CAN_OPEN' : 'CLOSED'
    } else {
      status = dispute.status
    }

    return NextResponse.json({
      bookingId: booking.id,
      bookingStatus: booking.status,
      canOpenDispute,
      timeRemainingMs,
      windowHours,
      status,
      nextSteps: nextStepsFor(status, canOpenDispute, vendorResponded),
      dispute: dispute
        ? {
            id: dispute.id,
            status: dispute.status,
            reason: dispute.reason,
            description: dispute.description,
            customerClaim: dispute.customerClaim,
            vendorResponse: dispute.vendorResponse,
            adminNotes: dispute.adminNotes,
            resolution: dispute.resolution,
            resolvedAt: dispute.resolvedAt,
            openedAt: dispute.createdAt,
            updatedAt: dispute.updatedAt,
            vendorResponded,
            responseWindowRemainingMs,
            evidence: dispute.evidence,
          }
        : null,
      referenceTime,
      timeElapsedMs,
    })
  } catch (error) {
    console.error('Error fetching dispute status:', error)
    return NextResponse.json({ error: 'Failed to fetch dispute status' }, { status: 500 })
  }
}
