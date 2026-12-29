import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import {
  isSupportCoreAccessAllowed,
  supportCoreNotFound,
  isSameOrigin,
  isLoggedIn,
  getGuaranteedClientIp,
  supportCoreRateLimit,
  readJsonBody,
  safeError,
} from '@/lib/support-core/proxy'
import { appendGuestMessage, findGuestConversation, GuestMessageInput, MAX_VISITOR_MESSAGES, GUEST_SENDER_TYPE, STAFF_SENDER_TYPES, EmptyMessageError, TicketClosedError } from '@/lib/support-core/guest-message'
import { guestRateLimit, isValidGuestTokenFormat } from '@/lib/support-core/guest-rate-limit'

export const dynamic = 'force-dynamic'

export const MAX_THREAD_MESSAGE_LENGTH = 4000

// Public display label for a staff reply: the sender's first name only, plus
// the support brand. Never email, id or role. Falls back to the brand name
// when no first name is available.
const SUPPORT_DISPLAY_NAME = 'Dhream Market Support'

function staffDisplayLabel(senderName: string | null): string {
  const firstName = senderName?.trim().split(/\s+/, 1)[0] ?? ''
  return firstName ? `${firstName} · ${SUPPORT_DISPLAY_NAME}` : SUPPORT_DISPLAY_NAME
}

type ThreadSender = 'visitor' | 'support'

function mapSender(senderType: string): ThreadSender {
  return senderType === GUEST_SENDER_TYPE || senderType === 'CUSTOMER' ? 'visitor' : 'support'
}

function guestCookie(request: NextRequest): string | null {
  return request.cookies.get('support_guest_token')?.value || null
}

// GET /api/support-core/thread — returns this guest's open or latest handoff
// conversation, identified only from the HttpOnly support_guest_token cookie.
// No ticket id is accepted from the browser. Only message text, sender and time
// are exposed; no staff ids or internal fields.
export async function GET(request: NextRequest) {
  if (!(await isSupportCoreAccessAllowed(request))) return supportCoreNotFound()

  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (isLoggedIn(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const guestToken = guestCookie(request)
  if (!guestToken) {
    return NextResponse.json({ conversation: null, messages: [] })
  }

  if (!isValidGuestTokenFormat(guestToken)) {
    return NextResponse.json({ conversation: null, messages: [] })
  }

   const ip = getGuaranteedClientIp(request.headers)
   const rateLimit = guestRateLimit(ip, guestToken, 'thread-get', {
     guest: { windowMs: 60 * 1000, maxRequests: 60 },
     ip: { windowMs: 60 * 1000, maxRequests: 300 },
   })
  if (rateLimit.success !== true) return rateLimit.response

  const conversation = await findGuestConversation(guestToken)
  if (!conversation) {
    return NextResponse.json({ conversation: null, messages: [] })
  }

  const prisma = getPrisma()
  const messages = await prisma.supportMessage.findMany({
    where: { ticketId: conversation.ticket.id },
    orderBy: { createdAt: 'asc' },
    select: { senderType: true, senderName: true, message: true, createdAt: true },
  })

  // Mark staff replies as read by the guest when the thread is opened.
  await prisma.supportMessage.updateMany({
    where: {
      ticketId: conversation.ticket.id,
      senderType: { in: STAFF_SENDER_TYPES },
      isRead: false,
    },
    data: { isRead: true },
  })
  await prisma.supportConversation.update({
    where: { id: conversation.id },
    data: { isReadByCustomer: true },
  })

  return NextResponse.json({
    conversation: { status: conversation.status },
    messages: messages.map((message) => {
      const item: {
        text: string
        sender: ThreadSender
        time: string
        senderLabel?: string
      } = {
        text: message.message,
        sender: mapSender(message.senderType),
        time: message.createdAt?.toISOString() ?? '',
      }
      if (STAFF_SENDER_TYPES.includes(message.senderType)) {
        item.senderLabel = staffDisplayLabel(message.senderName ?? null)
      }
      return item
    }),
  })
}

// POST /api/support-core/thread — adds a guest follow-up to the cookie-identified
// conversation. Follows the existing resolved/closed ticket status rule: a guest
// reply reopens a resolved or closed ticket and the status is reported back.
export async function POST(request: NextRequest) {
  if (!(await isSupportCoreAccessAllowed(request))) return supportCoreNotFound()

  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (isLoggedIn(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const guestToken = guestCookie(request)
  if (!guestToken) {
    return NextResponse.json({ error: 'Unable to identify session' }, { status: 400 })
  }

  if (!isValidGuestTokenFormat(guestToken)) {
    return NextResponse.json({ error: 'Unable to identify session' }, { status: 400 })
  }

   const ip = getGuaranteedClientIp(request.headers)
   const rateLimit = supportCoreRateLimit(ip, 'thread')
   if (rateLimit.success !== true) return rateLimit.response

   const guestRateLimitResult = guestRateLimit(ip, guestToken, 'thread-post', {
     guest: { windowMs: 60 * 1000, maxRequests: 10 },
   })
  if (guestRateLimitResult.success !== true) return guestRateLimitResult.response

  const bodyResult = await readJsonBody(request)
  if (!bodyResult.ok) return bodyResult.response
  const body = bodyResult.body as Record<string, unknown>

  if (typeof body.message !== 'string' || body.message.length < 1 || body.message.length > MAX_THREAD_MESSAGE_LENGTH) {
    return NextResponse.json(
      { error: `message must be a string between 1 and ${MAX_THREAD_MESSAGE_LENGTH} characters` },
      { status: 400 },
    )
  }

  const conversation = await findGuestConversation(guestToken)
  if (!conversation) {
    return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
  }

  const ticket = conversation.ticket
  const input: GuestMessageInput = {
    ticketId: ticket.id,
    guestToken,
    message: body.message,
    conversationId: conversation.id,
    ticketSubject: ticket.subject || 'Support ticket',
    ticketStatus: ticket.status,
    allowReopen: true,
  }

  try {
    const result = await appendGuestMessage(input)
    if (!result.appended) {
      return NextResponse.json({ error: 'Reply limit reached' }, { status: 429 })
    }
    return NextResponse.json(result, { status: 201 })
  } catch (error) {
    if (error instanceof TicketClosedError) {
      return NextResponse.json({ error: 'closed' }, { status: 409 })
    }
    if (error instanceof EmptyMessageError) {
      return NextResponse.json({ error: 'Message must not be empty' }, { status: 400 })
    }
    return safeError('Upstream unavailable. Please try again later.', 502)
  }
}
