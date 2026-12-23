import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { sanitizeUserContent } from '@/lib/sanitize'

export async function POST(request: NextRequest, { params }: { params: { id: string; reviewId: string } }) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      const response = NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      response.cookies.set('token', '', { expires: new Date(0), path: '/' })
      return response
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      const response = NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      response.cookies.set('token', '', { expires: new Date(0), path: '/' })
      return response
    }

    const payload = outcome
    if (payload.role !== 'VENDOR' && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
      return NextResponse.json({ error: 'Only vendors can reply to reviews' }, { status: 403 })
    }

    const { reviewId } = params
    const { message } = await request.json()

    if (!message || !message.trim()) {
      return NextResponse.json({ error: 'Message is required' }, { status: 400 })
    }

    if (message.trim().length > 2000) {
      return NextResponse.json({ error: 'Message must be under 2000 characters' }, { status: 400 })
    }

    const sanitizedMessage = sanitizeUserContent(message.trim(), { maxLength: 2000 })

    const review = await getPrisma().serviceReview.findUnique({
      where: { id: reviewId },
      include: { service: { select: { vendorId: true } } },
    })

    if (!review) {
      return NextResponse.json({ error: 'Review not found' }, { status: 404 })
    }

    if (review.service.vendorId !== payload.userId && payload.role !== 'SUPER_ADMIN' && payload.role !== 'ADMIN') {
      return NextResponse.json({ error: 'You can only reply to reviews of your own services' }, { status: 403 })
    }

    const repliedAt = new Date()

    const updated = await getPrisma().serviceReview.updateMany({
      where: { id: reviewId, vendorReply: null },
      data: {
        vendorReply: sanitizedMessage,
        vendorRepliedAt: repliedAt,
        vendorRepliedBy: payload.userId,
      },
    })

    if (updated.count !== 1) {
      return NextResponse.json({ error: 'You can only reply to this review once' }, { status: 409 })
    }

    return NextResponse.json({
      reply: {
        id: reviewId,
        vendorReply: sanitizedMessage,
        vendorRepliedAt: repliedAt,
        vendorRepliedBy: payload.userId,
      },
    }, { status: 201 })
  } catch (error) {
    console.error('Error creating service review vendor reply:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}