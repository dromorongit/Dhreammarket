import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit } from '@/lib/rate-limit'
import { uploadImage } from '@/lib/cloudinary'
import { respondToDispute } from '@/lib/booking'
import { createNotification } from '@/lib/notifications'
import { NotificationType } from '@prisma/client'
import { createAuditLog } from '@/lib/audit-log'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_EVIDENCE_FILES = 5
const MAX_FILE_SIZE = 10 * 1024 * 1024

interface RouteParams {
  params: { id: string }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const rateLimitCheck = rateLimit('vendor-dispute-respond')(request)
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

    if (payload.role !== 'VENDOR') {
      return NextResponse.json({ error: 'Forbidden: Vendor access required' }, { status: 403 })
    }

    const formData = await request.formData()
    const response = formData.get('response')?.toString()
    const files = formData.getAll('evidence') as File[]

    if (!response || !response.trim()) {
      return NextResponse.json({ error: 'Response text is required' }, { status: 400 })
    }

    if (files.length > MAX_EVIDENCE_FILES) {
      return NextResponse.json({ error: `Maximum ${MAX_EVIDENCE_FILES} evidence files allowed` }, { status: 400 })
    }

    const booking = await getPrisma().booking.findUnique({
      where: { id },
      select: {
        id: true,
        vendorId: true,
        customerId: true,
        status: true,
        dispute: { select: { id: true, status: true, vendorResponse: true, createdAt: true } },
        slot: { select: { service: { select: { title: true } } } },
      },
    })

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    if (booking.vendorId !== payload.userId) {
      return NextResponse.json({ error: 'Forbidden: Not your booking' }, { status: 403 })
    }

    if (!booking.dispute || booking.dispute.status !== 'OPEN') {
      return NextResponse.json({ error: 'No open dispute to respond to' }, { status: 400 })
    }

    if (booking.dispute.vendorResponse) {
      return NextResponse.json({ error: 'You have already responded to this dispute' }, { status: 409 })
    }

    // Upload evidence files (reuse the existing upload util)
    const evidenceUrls: string[] = []
    for (const file of files) {
      if (file.size > MAX_FILE_SIZE) {
        return NextResponse.json({ error: 'File too large. Maximum size is 10MB.' }, { status: 400 })
      }
      const uploaded = await uploadImage(file, 'dhream-market/disputes')
      evidenceUrls.push(uploaded.url)
    }

    const result = await respondToDispute(
      booking.id,
      payload.userId,
      payload.role,
      response.trim(),
      evidenceUrls.length > 0 ? evidenceUrls : undefined
    )

    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: 400 })
    }

    await createAuditLog({
      userId: payload.userId,
      userRole: payload.role,
      action: 'ORDER_REFUND_REQUESTED',
      entityType: 'BOOKING',
      entityId: booking.id,
      afterData: { disputeId: booking.dispute.id, response, evidenceCount: evidenceUrls.length },
    })

    return NextResponse.json({
      message: 'Dispute response recorded',
      disputeId: booking.dispute.id,
      evidenceCount: evidenceUrls.length,
    })
  } catch (error) {
    console.error('Error responding to dispute:', error)
    return NextResponse.json({ error: 'Failed to respond to dispute' }, { status: 500 })
  }
}
