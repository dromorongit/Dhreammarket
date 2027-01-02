import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { sanitizeUserContent } from '@/lib/sanitize'
import { PerformanceLogger } from '@/lib/performance'

interface RouteParams {
  params: { id: string }
}

const REVIEW_WINDOW_DAYS = 30

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: RouteParams) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params
    const token = request.cookies.get('token')?.value
    if (!token) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    if (payload.role !== 'CUSTOMER') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Only customers can submit reviews' }, { status: 403 })
    }

    const booking = await getPrisma().booking.findUnique({
      where: { id },
      include: {
        service: { select: { id: true, title: true } },
        store: { select: { id: true } },
        dispute: { select: { id: true, status: true } },
        payments: { select: { id: true, type: true, status: true } },
        serviceReviews: { select: { id: true } },
      },
    })

    if (!booking) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    // Only the booking's own customer can review it.
    if (booking.customerId !== payload.userId) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Booking must be completed.
    if (booking.status !== 'COMPLETED') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Only completed bookings can be reviewed' }, { status: 400 })
    }

    // Deposit must be paid online.
    const depositPaidOnline =
      booking.source === 'ONLINE' &&
      booking.payments.some((p) => p.type === 'DEPOSIT' && p.status === 'PAID')
    if (!depositPaidOnline) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Deposit must be paid online before reviewing' }, { status: 400 })
    }

    // No open dispute.
    if (booking.dispute && booking.dispute.status === 'OPEN') {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Cannot review a booking with an open dispute' }, { status: 400 })
    }

    // Within 30 days of completion.
    if (!booking.completedAt) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Booking has no completion date' }, { status: 400 })
    }
    const daysSinceCompletion =
      (Date.now() - new Date(booking.completedAt).getTime()) / (1000 * 60 * 60 * 24)
    if (daysSinceCompletion > REVIEW_WINDOW_DAYS) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Review window of 30 days after completion has expired' }, { status: 400 })
    }

    // One review per booking.
    if (booking.serviceReviews && booking.serviceReviews.length > 0) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'You have already reviewed this booking' }, { status: 400 })
    }

    const body = await request.json()
    const { rating, comment } = body

    if (rating === undefined || rating === null) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Rating is required' }, { status: 400 })
    }

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Rating must be a whole number between 1 and 5' }, { status: 400 })
    }

    if (!comment || !comment.trim() || comment.trim().length < 5) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Comment is required and must be at least 5 characters' }, { status: 400 })
    }

    const sanitizedComment = sanitizeUserContent(comment.trim())

    const review = await getPrisma().$transaction(async (tx) => {
      const created = await tx.serviceReview.create({
        data: {
          serviceId: booking.serviceId,
          userId: payload.userId,
          bookingId: booking.id,
          rating,
          comment: sanitizedComment || null,
          isVerifiedPurchase: true,
          isApproved: true,
          isHidden: false,
        },
      })

      // Recalculate the store's average rating and review count in the same
      // transaction, counting only approved and not-hidden reviews.
      const agg = await tx.serviceReview.aggregate({
        where: {
          booking: { storeId: booking.storeId },
          isApproved: true,
          isHidden: false,
        },
        _count: { _all: true },
        _avg: { rating: true },
      })

      const reviewCount = agg?._count?._all ?? 0
      const ratingSum = agg?._avg?.rating ?? 0
      const averageRating = reviewCount > 0 ? Number(Number(ratingSum).toFixed(1)) : 0

      await tx.store.update({
        where: { id: booking.storeId },
        data: { averageRating: parseFloat(averageRating.toFixed(1)), reviewCount },
      })

      return created
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ review }, { status: 201 })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error creating booking review:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
