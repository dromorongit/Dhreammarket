import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'

interface RouteParams {
  params: { id: string }
}

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: RouteParams) {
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

    const dispute = await getPrisma().bookingDispute.findUnique({
      where: { id },
      include: {
        booking: {
          include: {
            customer: { select: { id: true, email: true, profile: true } },
            vendor: { select: { id: true, email: true, profile: true } },
            store: { select: { id: true, name: true, isVerified: true, vendorReliability: true } },
            payments: {
              select: { id: true, type: true, status: true, amount: true, currency: true, reference: true, paystackRef: true, refundedAmount: true, paidAt: true, unapplied: true },
            },
            statusHistory: {
              orderBy: { createdAt: 'desc' },
              select: { id: true, status: true, changedBy: true, actorType: true, notes: true, createdAt: true },
            },
          },
        },
        evidence: {
          orderBy: { createdAt: 'desc' },
          select: { id: true, url: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true },
        },
      },
    })

    if (!dispute) {
      return NextResponse.json({ error: 'Dispute not found' }, { status: 404 })
    }

    return NextResponse.json({
      dispute: {
        id: dispute.id,
        status: dispute.status,
        reason: dispute.reason,
        description: dispute.description,
        customerClaim: dispute.customerClaim,
        vendorResponse: dispute.vendorResponse,
        adminNotes: dispute.adminNotes,
        resolution: dispute.resolution,
        resolvedAt: dispute.resolvedAt,
        createdAt: dispute.createdAt,
        updatedAt: dispute.updatedAt,
      },
      booking: dispute.booking,
      evidence: dispute.evidence,
    })
  } catch (error) {
    console.error('Admin dispute detail error:', error)
    return NextResponse.json({ error: 'Failed to fetch dispute' }, { status: 500 })
  }
}
