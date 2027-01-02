import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit } from '@/lib/rate-limit'
import { uploadImage } from '@/lib/cloudinary'
import { disputeBooking, DISPUTE_REASONS, type DisputeReason } from '@/lib/booking'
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

    const formData = await request.formData()
    const reason = formData.get('reason')?.toString()
    const description = formData.get('description')?.toString() || undefined
    const files = formData.getAll('evidence') as File[]

    if (!reason || !DISPUTE_REASONS.includes(reason as DisputeReason)) {
      return NextResponse.json({ error: 'Valid reason is required' }, { status: 400 })
    }

    if (!description || !description.trim()) {
      return NextResponse.json({ error: 'Description is required' }, { status: 400 })
    }

    if (files.length > MAX_EVIDENCE_FILES) {
      return NextResponse.json({ error: `Maximum ${MAX_EVIDENCE_FILES} evidence files allowed` }, { status: 400 })
    }

    const booking = await getPrisma().booking.findUnique({
      where: { id },
      select: {
        id: true,
        customerId: true,
        vendorId: true,
        status: true,
        dispute: { select: { id: true } },
        slot: { select: { service: { select: { title: true } } } },
      },
    })

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    if (booking.customerId !== payload.userId) {
      return NextResponse.json({ error: 'Forbidden: Not your booking' }, { status: 403 })
    }

    if (booking.dispute) {
      return NextResponse.json({ error: 'A dispute already exists for this booking' }, { status: 409 })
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

    const result = await disputeBooking(
      booking.id,
      payload.userId,
      payload.role,
      reason,
      description.trim(),
      evidenceUrls.length > 0 ? evidenceUrls : undefined
    )

    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: 400 })
    }

    // Notify admins of the new dispute
    const admins = await getPrisma().user.findMany({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    for (const admin of admins) {
      await createNotification(
        admin.id,
        NotificationType.DISPUTE_OPENED,
        'New Dispute Opened',
        `A dispute has been opened for booking "${booking.slot?.service?.title || 'service'}" (reason: ${reason}).`
      )
    }

    await createAuditLog({
      userId: payload.userId,
      userRole: payload.role,
      action: 'ORDER_REFUND_REQUESTED',
      entityType: 'BOOKING',
      entityId: booking.id,
      afterData: { reason, description, evidenceCount: evidenceUrls.length },
    })

    return NextResponse.json({
      message: 'Dispute opened',
      bookingId: booking.id,
      reason,
      evidenceCount: evidenceUrls.length,
    })
  } catch (error) {
    console.error('Error opening dispute:', error)
    return NextResponse.json({ error: 'Failed to open dispute' }, { status: 500 })
  }
}
