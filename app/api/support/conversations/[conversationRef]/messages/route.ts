import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { sanitizeUserContent } from '@/lib/sanitize'
import { MAX_VISITOR_MESSAGES } from '@/lib/support-core/guest-message'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit, getClientIP } from '@/lib/rate-limit'
import { guestRateLimit, isValidGuestTokenFormat } from '@/lib/support-core/guest-rate-limit'

export const dynamic = 'force-dynamic'

async function getAuthenticatedUser(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return null
  const outcome = await verifyToken(token)
  if (!outcome.authenticated) return null
  return { userId: outcome.userId, role: outcome.role }
}

async function getGuestToken(request: NextRequest): Promise<string | null> {
  return request.cookies.get('support_guest_token')?.value || null
}

async function resolveConversation(request: NextRequest, conversationRef: string) {
  const prisma = getPrisma()
  const authUser = await getAuthenticatedUser(request)
  const guestToken = authUser ? null : await getGuestToken(request)

  const conversation = await prisma.supportConversation.findUnique({
    where: { conversationRef },
    include: { ticket: true },
  })

  if (!conversation) return null

  if (authUser) {
    if (conversation.customerType !== 'CUSTOMER') return null
    if (conversation.ticket.userId !== authUser.userId) return null
    return { conversation, identity: { type: 'CUSTOMER', userId: authUser.userId } }
  }

  if (guestToken && conversation.customerType === 'GUEST' && conversation.guestToken === guestToken) {
    return { conversation, identity: { type: 'GUEST', guestToken } }
  }

  return null
}

// GET /api/support/conversations/[conversationRef]/messages
export async function GET(request: NextRequest, { params }: { params: Promise<{ conversationRef: string }> }) {
  try {
    const { conversationRef } = await params
    const authUser = await getAuthenticatedUser(request)
    const guestToken = authUser ? null : request.cookies.get('support_guest_token')?.value || null

    // Guest: a cookie present that is not a valid token format is treated as no
    // valid session -> 404 before any rate limit or prisma call.
    if (!authUser && guestToken && !isValidGuestTokenFormat(guestToken)) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    }

    // Guest rate limiting for GET /api/support/conversations/[ref]/messages
    if (!authUser && guestToken) {
      const ip = getClientIP(request)
      const rateLimitResult = guestRateLimit(ip, guestToken, 'legacy-messages-get', {
        guest: { windowMs: 60 * 1000, maxRequests: 60 },
        ip: { windowMs: 60 * 1000, maxRequests: 300 },
      })
      if (rateLimitResult.success !== true) {
        return rateLimitResult.response
      }
    }

    const resolved = await resolveConversation(request, conversationRef)
    if (!resolved) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    }

    const prisma = getPrisma()
    const messages = await prisma.supportMessage.findMany({
      where: { ticketId: resolved.conversation.ticketId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        senderType: true,
        senderId: true,
        senderName: true,
        message: true,
        isRead: true,
        createdAt: true,
      },
    })

    await prisma.supportMessage.updateMany({
      where: { ticketId: resolved.conversation.ticketId, senderType: { not: 'CUSTOMER' }, isRead: false },
      data: { isRead: true },
    })

    await prisma.supportConversation.update({
      where: { id: resolved.conversation.id },
      data: { isReadByCustomer: true },
    })

    return NextResponse.json({ messages })
  } catch (error) {
    console.error('Error fetching messages:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST /api/support/conversations/[conversationRef]/messages
export async function POST(request: NextRequest, { params }: { params: Promise<{ conversationRef: string }> }) {
  const rateLimitCheck = rateLimit('support-message')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  try {
    const authUser = await getAuthenticatedUser(request)
    if (!authUser) {
      const guestToken = request.cookies.get('support_guest_token')?.value || null

      // Guest: a cookie present that is not a valid token format -> 404 before any
      // rate limit or prisma call.
      if (guestToken && !isValidGuestTokenFormat(guestToken)) {
        return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
      }

      // Guest rate limiting: 10 per minute per guest key (hashed token).
      if (guestToken) {
        const ip = getClientIP(request)
        const guestRateLimitCheck = guestRateLimit(ip, guestToken, 'legacy-messages-post', {
          guest: { windowMs: 60 * 1000, maxRequests: 10 },
        })
        if (!guestRateLimitCheck.success) {
          return guestRateLimitCheck.response
        }
      }
    }

    const resolved = await resolveConversation(request, (await params).conversationRef)
    if (!resolved) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    }

    const { message } = await request.json()
    if (!message || typeof message !== 'string') {
      return NextResponse.json({ error: 'Message is required' }, { status: 400 })
    }

    const sanitizedMessage = sanitizeUserContent(message, { maxLength: 5000 })
    if (sanitizedMessage.length === 0) {
      return NextResponse.json({ error: 'Message must not be empty' }, { status: 400 })
    }

    const prisma = getPrisma()
    const ticket = resolved.conversation.ticket

    // GUEST identity only: a closed ticket is terminal and the visitor message
    // cap is enforced on this ticket. CUSTOMER behaviour is unchanged.
    if (resolved.identity.type === 'GUEST') {
      if (ticket.status === 'CLOSED') {
        return NextResponse.json({ error: 'closed' }, { status: 409 })
      }
      const visitorMessageCount = await prisma.supportMessage.count({
        where: { ticketId: ticket.id, senderType: 'GUEST' },
      })
      if (visitorMessageCount >= MAX_VISITOR_MESSAGES) {
        return NextResponse.json({ error: 'Reply limit reached' }, { status: 429 })
      }
    }

    const supportMessage = await prisma.supportMessage.create({
      data: {
        ticketId: resolved.conversation.ticketId,
        senderType: resolved.identity.type as any,
        senderId: resolved.identity.type === 'CUSTOMER' ? resolved.identity.userId : null,
        message: sanitizedMessage,
        isRead: false,
      },
      select: {
        id: true,
        senderType: true,
        senderId: true,
        senderName: true,
        message: true,
        isRead: true,
        createdAt: true,
      },
    })

    await prisma.supportConversation.update({
      where: { id: resolved.conversation.id },
      data: {
        lastMessageAt: new Date(),
        isReadByAdmin: false,
        isReadByCustomer: resolved.identity.type === 'CUSTOMER',
        status: 'OPEN',
      },
    })

    await prisma.supportTicket.update({
      where: { id: resolved.conversation.ticketId },
      data: { updatedAt: new Date() },
    })

    return NextResponse.json({ message: supportMessage }, { status: 201 })
  } catch (error) {
    console.error('Error sending message:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
