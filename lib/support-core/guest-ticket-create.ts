import { PrismaClient } from '@prisma/client'
import { createNotification } from '@/lib/notifications'
import { randomBytes } from 'crypto'

type TxClient = Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$use' | '$extends'>

export interface CreateGuestTicketInput {
  guestToken: string
  subject: string
  message: string
  type: string
  escalationReason?: string
}

export interface GuestTicketResult {
  ticket: {
    id: string
    subject: string
    message: string
    type: string
    status: string
    priority: string
    createdAt: Date
    updatedAt: Date
  }
  conversationRef: string
}

async function createConversationForTicket(
  prisma: TxClient,
  ticketId: string,
  guestToken?: string,
) {
  const conversationRef = randomBytes(16).toString('hex')
  await prisma.supportConversation.create({
    data: {
      ticketId,
      conversationRef,
      guestToken: guestToken || null,
      customerType: 'GUEST',
      assignedAdminId: null,
      status: 'OPEN',
      isReadByCustomer: false,
      isReadByAdmin: false,
    },
  })
  return conversationRef
}

export async function createGuestTicket(
  prisma: TxClient,
  input: CreateGuestTicketInput,
): Promise<GuestTicketResult> {
  const { guestToken, subject, message, type, escalationReason } = input

  const { ticket, conversationRef } = await prisma.$transaction(async (tx) => {
    const createdTicket = await tx.supportTicket.create({
      data: {
        userId: null,
        subject: subject || 'Support handoff',
        message,
        type: type as any,
        priority: 'MEDIUM',
        status: 'OPEN',
        guestToken,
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

    const conversationRef = await createConversationForTicket(
      tx,
      createdTicket.id,
      guestToken,
    )

    await tx.supportMessage.create({
      data: {
        ticketId: createdTicket.id,
        senderType: 'GUEST',
        senderId: null,
        message,
        isRead: false,
      },
    })

    await tx.supportConversation.update({
      where: { ticketId: createdTicket.id },
      data: { lastMessageAt: new Date() },
    })

    return { ticket: createdTicket, conversationRef }
  })

  return { ticket, conversationRef }
}

export type NotifyAdminKind = 'handoff' | 'escalation'

export interface NotifyAdminsNewGuestTicketInput {
  ticketId: string
  subject: string
  kind: NotifyAdminKind
  escalationTag?: string
}

export async function notifyAdminsNewGuestTicket(
  prisma: ReturnType<typeof import('@/lib/prisma').getPrisma>,
  input: NotifyAdminsNewGuestTicketInput,
): Promise<void> {
  const { ticketId, subject, kind, escalationTag } = input
  let adminUsers: Array<{ id: string }> = []
  try {
    adminUsers = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
  } catch (error) {
    console.error(`notifyAdminsNewGuestTicket: admin lookup failed for ticket ${ticketId}`, error)
    return
  }

  const displaySubject = subject || 'Support handoff'
  for (const admin of adminUsers) {
    try {
      if (kind === 'escalation') {
        const sanitizedTag = escalationTag ? escalationTag.replace(/[^a-zA-Z0-9_:-]/g, '') : 'unknown'
        await createNotification(
          admin.id,
          'SUPPORT_TICKET_CREATED',
          'New Chloe escalation',
          `Chloe escalated a chat: ${sanitizedTag}`,
        )
      } else {
        await createNotification(
          admin.id,
          'SUPPORT_TICKET_CREATED',
          'New anonymous support handoff',
          `A new anonymous support handoff was submitted: "${displaySubject}"`,
        )
      }
    } catch (error) {
      console.error(`notifyAdminsNewGuestTicket: notification failed for ticket ${ticketId}`, error)
    }
  }
}