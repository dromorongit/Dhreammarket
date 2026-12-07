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
import { sanitizeUserContent } from '@/lib/sanitize'
import { redactSensitiveText } from '@/lib/support-core/redact'
import { createNotification } from '@/lib/notifications'
import { SupportMessageSenderType } from '@prisma/client'

export const dynamic = 'force-dynamic'

export const MAX_THREAD_MESSAGE_LENGTH = 4000

const GUEST_SENDER_TYPE = 'GUEST' as SupportMessageSenderType
const STAFF_SENDER_TYPES: SupportMessageSenderType[] = ['ADMIN', 'SUPER_ADMIN']
const REOPEN_STATUSES = ['RESOLVED', 'CLOSED']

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

async function findGuestConversation(prisma: ReturnType<typeof getPrisma>, guestToken: string) {
  return prisma.supportConversation.findFirst({
    where: { customerType: 'GUEST', guestToken },
    include: { ticket: { select: { id: true, status: true, subject: true } } },
    orderBy: { lastMessageAt: 'desc' },
  })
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

  const prisma = getPrisma()
  const conversation = await findGuestConversation(prisma, guestToken)
  if (!conversation) {
    return NextResponse.json({ conversation: null, messages: [] })
  }

  const messages = await prisma.supportMessage.findMany({
    where: { ticketId: conversation.ticketId },
    orderBy: { createdAt: 'asc' },
    select: { senderType: true, senderName: true, message: true, createdAt: true },
  })

  // Mark staff replies as read by the guest when the thread is opened.
  await prisma.supportMessage.updateMany({
    where: {
      ticketId: conversation.ticketId,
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

  const ip = getGuaranteedClientIp(request.headers)
  const rateLimit = supportCoreRateLimit(ip, 'thread')
  if (rateLimit.success !== true) return rateLimit.response

  const bodyResult = await readJsonBody(request)
  if (!bodyResult.ok) return bodyResult.response
  const body = bodyResult.body as Record<string, unknown>

  if (typeof body.message !== 'string' || body.message.length < 1 || body.message.length > MAX_THREAD_MESSAGE_LENGTH) {
    return NextResponse.json(
      { error: `message must be a string between 1 and ${MAX_THREAD_MESSAGE_LENGTH} characters` },
      { status: 400 },
    )
  }

  const guestToken = guestCookie(request)
  if (!guestToken) {
    return NextResponse.json({ error: 'Unable to identify session' }, { status: 400 })
  }

  const message = redactSensitiveText(sanitizeUserContent(body.message, { maxLength: MAX_THREAD_MESSAGE_LENGTH }))
  if (message.length < 1) {
    return NextResponse.json({ error: 'Message must not be empty' }, { status: 400 })
  }

  const prisma = getPrisma()
  const conversation = await findGuestConversation(prisma, guestToken)
  if (!conversation) {
    return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
  }

  const ticket = conversation.ticket
  const wasReopenable = REOPEN_STATUSES.includes(ticket.status)
  const nextStatus = wasReopenable ? 'OPEN' : ticket.status

  const latestMessage = await prisma.supportMessage.findFirst({
    where: { ticketId: ticket.id },
    orderBy: { createdAt: 'desc' },
    select: { senderType: true },
  })

  const created = await prisma.supportMessage.create({
    data: {
      ticketId: ticket.id,
      senderType: GUEST_SENDER_TYPE,
      senderId: null,
      message,
      isRead: false,
    },
    select: { createdAt: true },
  })

  await prisma.supportTicket.update({
    where: { id: ticket.id },
    data: { status: nextStatus, updatedAt: new Date() },
  })

  await prisma.supportConversation.update({
    where: { id: conversation.id },
    data: {
      lastMessageAt: new Date(),
      status: nextStatus,
      isReadByAdmin: false,
      isReadByCustomer: true,
    },
  })

  // Notify admins in-app once per staff-reply cycle: only when the visitor is
  // replying to a staff message, so repeated visitor messages do not flood admins.
  if (latestMessage && STAFF_SENDER_TYPES.includes(latestMessage.senderType)) {
    const adminUsers = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    const displaySubject = ticket.subject || 'Support ticket'
    for (const admin of adminUsers) {
      await createNotification(
        admin.id,
        'SUPPORT_TICKET_REPLIED',
        'Visitor reply received',
        `A visitor replied to support ticket "${displaySubject}".`,
      )
    }
  }

  return NextResponse.json(
    {
      message: 'Reply sent',
      sender: 'visitor',
      text: message,
      time: created.createdAt?.toISOString() ?? '',
      status: nextStatus,
      reopened: wasReopenable,
    },
    { status: 201 },
  )
}
