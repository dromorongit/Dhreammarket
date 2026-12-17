import { PrismaClient } from '@prisma/client'
import { createNotification } from '@/lib/notifications'
import { sanitizeUserContent } from '@/lib/sanitize'
import { randomBytes } from 'crypto'
import {
  EmptyMessageError,
  TicketClosedError,
  MAX_VISITOR_MESSAGES,
} from '@/lib/support-core/guest-message'
import { SupportMessageSenderType, SupportTicketStatus } from '@prisma/client'

type TxClient = Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$use' | '$extends'>

export interface OpenUserConversation {
  ticketId: string
  ticketStatus: string
  ticketSubject: string
  conversationId: string
  conversationRef: string
}

export interface CreateUserTicketInput {
  userId: string
  subject: string
  message: string
  type: string
  escalationReason?: string
}

export interface CreateUserTicketResult {
  created: boolean
  ticketId?: string
  conversationRef?: string
  existing?: OpenUserConversation
}

export interface AppendUserMessageInput {
  userId: string
  ticketId: string
  conversationId: string
  message: string
  ticketSubject: string
  allowReopen: boolean
}

export interface AppendUserMessageResult {
  appended: boolean
  priorCustomerMessageCount?: number
  reopened?: boolean
  skipped?: string
}

interface AppendUserMessageTxResult extends AppendUserMessageResult {
  _notifyAdmins?: boolean
}

export async function findOpenUserConversation(
  prisma: TxClient,
  userId: string,
): Promise<OpenUserConversation | null> {
  const conversation = await prisma.supportConversation.findFirst({
    where: {
      customerType: 'CUSTOMER',
      status: { in: ['OPEN', 'IN_PROGRESS'] },
      ticket: { userId },
    },
    include: {
      ticket: { select: { id: true, status: true, subject: true } },
    },
    orderBy: { lastMessageAt: 'desc' },
  })
  if (!conversation) return null
  return {
    ticketId: conversation.ticket.id,
    ticketStatus: conversation.ticket.status,
    ticketSubject: conversation.ticket.subject,
    conversationId: conversation.id,
    conversationRef: conversation.conversationRef,
  }
}

export async function createUserTicket(
  prisma: TxClient,
  input: CreateUserTicketInput,
): Promise<CreateUserTicketResult> {
  const { userId, subject, message, type, escalationReason } = input

  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('user-ticket:' || ${userId}))`

    const existing = await findOpenUserConversation(tx, userId)
    if (existing) {
      return { created: false, existing }
    }

    const createdTicket = await tx.supportTicket.create({
      data: {
        userId,
        subject: subject || 'Support ticket',
        message,
        type: type as any,
        priority: 'MEDIUM',
        status: 'OPEN',
        escalationReason: escalationReason ?? null,
      },
      select: {
        id: true,
        subject: true,
        message: true,
        type: true,
        status: true,
        priority: true,
        createdAt: true,
        updatedAt: true,
      },
    })

    const conversationRef = randomBytes(16).toString('hex')
    await tx.supportConversation.create({
      data: {
        ticketId: createdTicket.id,
        conversationRef,
        guestToken: null,
        customerType: 'CUSTOMER',
        assignedAdminId: null,
        status: 'OPEN',
        isReadByCustomer: false,
        isReadByAdmin: false,
      },
    })

    await tx.supportMessage.create({
      data: {
        ticketId: createdTicket.id,
        senderType: 'CUSTOMER' as SupportMessageSenderType,
        senderId: userId,
        message,
        isRead: false,
      },
    })

    await tx.supportConversation.update({
      where: { ticketId: createdTicket.id },
      data: { lastMessageAt: new Date() },
    })

    return { created: true, ticketId: createdTicket.id, conversationRef }
  })

  return result
}

export async function appendUserMessage(
  prisma: TxClient,
  input: AppendUserMessageInput,
): Promise<AppendUserMessageResult> {
  const { userId, ticketId, conversationId, message, ticketSubject, allowReopen } = input

  const sanitized = sanitizeUserContent(message, { maxLength: 4000 })
  if (sanitized.length < 1) {
    throw new EmptyMessageError()
  }

  const result = await prisma.$transaction(async (tx): Promise<AppendUserMessageTxResult> => {
    const ticket = await tx.supportTicket.findUnique({
      where: { id: ticketId },
      select: { id: true, userId: true, status: true },
    })
    if (!ticket || ticket.userId !== userId) {
      throw new Error('forbidden')
    }

    const actualStatus = ticket.status

    if (actualStatus === 'CLOSED') {
      throw new TicketClosedError()
    }

    const priorCustomerMessageCount = await tx.supportMessage.count({
      where: { ticketId, senderType: 'CUSTOMER' as SupportMessageSenderType },
    })

    if (priorCustomerMessageCount >= MAX_VISITOR_MESSAGES) {
      return {
        appended: false,
        priorCustomerMessageCount,
      } as const
    }

    let nextStatus: SupportTicketStatus
    let reopened = false

    if (actualStatus === 'RESOLVED') {
      if (allowReopen) {
        nextStatus = 'OPEN'
        reopened = true
      } else {
        return {
          appended: false,
          skipped: 'not_open',
          priorCustomerMessageCount,
        } as const
      }
    } else {
      nextStatus = actualStatus
    }

    const latestMessage = await tx.supportMessage.findFirst({
      where: { ticketId },
      orderBy: { createdAt: 'desc' },
      select: { senderType: true },
    })

    const notifyAdmins =
      !!latestMessage &&
      ['ADMIN', 'SUPER_ADMIN'].includes(latestMessage.senderType as string)

    await tx.supportMessage.create({
      data: {
        ticketId,
        senderType: 'CUSTOMER' as SupportMessageSenderType,
        senderId: userId,
        message: sanitized,
        isRead: false,
      },
    })

    const conversationUpdate = await tx.supportConversation.updateMany({
      where: { id: conversationId, ticketId },
      data: {
        lastMessageAt: new Date(),
        isReadByAdmin: false,
        isReadByCustomer: true,
        status: nextStatus,
      },
    })

    if (conversationUpdate.count !== 1) {
      throw new Error('forbidden')
    }

    await tx.supportTicket.update({
      where: { id: ticketId },
      data: { status: nextStatus, updatedAt: new Date() },
    })

    return {
      appended: true,
      priorCustomerMessageCount,
      reopened,
      _notifyAdmins: notifyAdmins,
    } as const
  })

  if (result._notifyAdmins) {
    let adminUsers: { id: string }[]
    try {
      adminUsers = await prisma.user.findMany({
        where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
        select: { id: true },
      })
    } catch (error) {
      console.error(`Failed to load admins for ticket ${ticketId}`)
      adminUsers = []
    }
    const displaySubject = ticketSubject || 'Support ticket'
    for (const admin of adminUsers) {
      try {
        await createNotification(
          admin.id,
          'SUPPORT_TICKET_REPLIED',
          'Customer reply received',
          `A customer replied to support ticket "${displaySubject}".`,
        )
      } catch (error) {
        console.error(`Failed to send support notification for ticket ${ticketId}`)
      }
    }
  }

  const { _notifyAdmins: _ignored, ...publicResult } = result
  return publicResult
}
