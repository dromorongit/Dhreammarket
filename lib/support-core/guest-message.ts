import { getPrisma } from '@/lib/prisma'
import { createNotification } from '@/lib/notifications'
import { sanitizeUserContent } from '@/lib/sanitize'
import { redactSensitiveText } from '@/lib/support-core/redact'
import { SupportMessageSenderType, SupportTicketStatus } from '@prisma/client'

const GUEST_SENDER_TYPE = 'GUEST' as SupportMessageSenderType
const STAFF_SENDER_TYPES: SupportMessageSenderType[] = ['ADMIN', 'SUPER_ADMIN']
const SUPPORT_DISPLAY_NAME = 'Dhream Market Support'
const MAX_VISITOR_MESSAGES = 100

export class EmptyMessageError extends Error {
  constructor() {
    super('Message must not be empty')
    this.name = 'EmptyMessageError'
  }
}

export class TicketClosedError extends Error {
  constructor() {
    super('Ticket is closed')
    this.name = 'TicketClosedError'
  }
}

function staffDisplayLabel(senderName: string | null): string {
  const firstName = senderName?.trim().split(/\s+/, 1)[0] ?? ''
  return firstName ? `${firstName} · ${SUPPORT_DISPLAY_NAME}` : SUPPORT_DISPLAY_NAME
}

export interface GuestMessageInput {
  ticketId: string
  guestToken: string
  message: string
  conversationId: string
  ticketSubject: string
  ticketStatus: SupportTicketStatus
  allowReopen: boolean
}

export interface GuestMessageResult {
  message: string
  sender: 'visitor'
  text: string
  time: string
  status: string
  reopened: boolean
  visitorMessageCount: number
  priorVisitorMessageCount: number
  appended: boolean
  skipped?: string
}

export async function appendGuestMessage(input: GuestMessageInput): Promise<GuestMessageResult> {
  const { ticketId, message, conversationId, ticketSubject, ticketStatus, allowReopen } = input

  const sanitized = sanitizeUserContent(message, { maxLength: 4000 })
  const redacted = redactSensitiveText(sanitized)

  if (redacted.length < 1) {
    throw new EmptyMessageError()
  }

  const prisma = getPrisma()

  const result = await prisma.$transaction(async (tx) => {
    // Re-read the ticket status inside the transaction: never trust the caller's
    // (possibly stale) value. This fixes the status race.
    const ticket = await tx.supportTicket.findUnique({
      where: { id: ticketId },
      select: { status: true },
    })
    const actualStatus = ticket?.status

    // CLOSED is terminal: a guest reply must never reopen it.
    if (actualStatus === 'CLOSED') {
      throw new TicketClosedError()
    }

    const priorVisitorMessageCount = await tx.supportMessage.count({
      where: { ticketId, senderType: GUEST_SENDER_TYPE },
    })

    if (priorVisitorMessageCount >= MAX_VISITOR_MESSAGES) {
      return {
        appended: false,
        priorVisitorMessageCount,
        visitorMessageCount: priorVisitorMessageCount,
        status: actualStatus ?? ticketStatus,
        reopened: false,
      } as const
    }

    let nextStatus: SupportTicketStatus
    let reopened = false
    let skipped: string | undefined

    if (actualStatus === 'RESOLVED') {
      if (allowReopen) {
        nextStatus = 'OPEN'
        reopened = true
      } else {
        return {
          appended: false,
          skipped: 'not_open',
          priorVisitorMessageCount,
          visitorMessageCount: priorVisitorMessageCount,
          status: actualStatus,
          reopened: false,
        } as const
      }
    } else {
      nextStatus = actualStatus ?? ticketStatus
    }

    const latestMessage = await tx.supportMessage.findFirst({
      where: { ticketId },
      orderBy: { createdAt: 'desc' },
      select: { senderType: true },
    })

    const created = await tx.supportMessage.create({
      data: {
        ticketId,
        senderType: GUEST_SENDER_TYPE,
        senderId: null,
        message: redacted,
        isRead: false,
      },
      select: { createdAt: true },
    })

    await tx.supportTicket.update({
      where: { id: ticketId },
      data: { status: nextStatus, updatedAt: new Date() },
    })

    await tx.supportConversation.update({
      where: { id: conversationId },
      data: {
        lastMessageAt: new Date(),
        status: nextStatus,
        isReadByAdmin: false,
        isReadByCustomer: true,
      },
    })

    return {
      appended: true,
      priorVisitorMessageCount,
      visitorMessageCount: priorVisitorMessageCount + 1,
      status: nextStatus,
      reopened,
      skipped,
      created,
      latestMessage,
    } as const
  })

  if (!result.appended) {
    return {
      message: result.skipped ? 'Ticket not open' : 'Reply limit reached',
      sender: 'visitor',
      text: redacted,
      time: new Date().toISOString(),
      status: result.status,
      reopened: result.reopened,
      visitorMessageCount: result.visitorMessageCount,
      priorVisitorMessageCount: result.priorVisitorMessageCount,
      appended: false,
      skipped: result.skipped,
    }
  }

  const { created, latestMessage } = result

  if (latestMessage && STAFF_SENDER_TYPES.includes(latestMessage.senderType)) {
    const adminUsers = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    const displaySubject = ticketSubject || 'Support ticket'
    for (const admin of adminUsers) {
      try {
        await createNotification(
          admin.id,
          'SUPPORT_TICKET_REPLIED',
          'Visitor reply received',
          `A visitor replied to support ticket "${displaySubject}".`,
        )
      } catch (error) {
        console.error(`Failed to send support notification for ticket ${ticketId}`)
      }
    }
  }

  return {
    message: 'Reply sent',
    sender: 'visitor',
    text: redacted,
    time: created.createdAt?.toISOString() ?? new Date().toISOString(),
    status: result.status,
    reopened: result.reopened,
    visitorMessageCount: result.visitorMessageCount,
    priorVisitorMessageCount: result.priorVisitorMessageCount,
    appended: true,
  }
}

export interface OpenGuestTicketWithConversation {
  id: string
  subject: string
  status: SupportTicketStatus
  conversation: {
    id: string
    guestToken: string
    status: string
  } | null
}

export async function findOpenGuestTicket(guestToken: string): Promise<OpenGuestTicketWithConversation | null> {
  const prisma = getPrisma()
  return prisma.supportTicket.findFirst({
    where: {
      guestToken,
      status: { in: ['OPEN', 'IN_PROGRESS'] },
    },
    include: {
      conversation: {
        select: { id: true, guestToken: true, status: true },
      },
    },
  }) as Promise<OpenGuestTicketWithConversation | null>
}

export async function findGuestConversation(guestToken: string) {
  const prisma = getPrisma()
  return prisma.supportConversation.findFirst({
    where: { customerType: 'GUEST', guestToken },
    include: { ticket: { select: { id: true, status: true, subject: true } } },
    orderBy: { lastMessageAt: 'desc' },
  })
}

export { GUEST_SENDER_TYPE, STAFF_SENDER_TYPES, SUPPORT_DISPLAY_NAME, staffDisplayLabel, MAX_VISITOR_MESSAGES }
