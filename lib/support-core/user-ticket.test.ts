import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  findOpenUserConversation,
  createUserTicket,
  appendUserMessage,
} from './user-ticket'
import { getPrisma } from '@/lib/prisma'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn() }))
vi.mock('@/lib/sanitize', () => ({
  sanitizeUserContent: vi.fn((message: string) => message),
}))
vi.mock('crypto', () => ({
  randomBytes: vi.fn((size: number) => Buffer.from('a'.repeat(size))),
}))

vi.mock('./guest-message', () => ({
  EmptyMessageError: class EmptyMessageError extends Error {
    constructor() {
      super('Message must not be empty')
      this.name = 'EmptyMessageError'
    }
  },
  TicketClosedError: class TicketClosedError extends Error {
    constructor() {
      super('Ticket is closed')
      this.name = 'TicketClosedError'
    }
  },
  MAX_VISITOR_MESSAGES: 100,
}))

const mockGetPrisma = getPrisma as any
const { createNotification } = await import('@/lib/notifications')
const mockCreateNotification = createNotification as any
const { sanitizeUserContent } = await import('@/lib/sanitize')
const mockSanitizeUserContent = sanitizeUserContent as any

const mockPrisma = vi.hoisted(() => ({
  supportTicket: {
    create: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  supportConversation: {
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    findFirst: vi.fn(),
  },
  supportMessage: {
    create: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
  },
  user: {
    findMany: vi.fn(),
  },
  $transaction: vi.fn(),
  $executeRaw: vi.fn(),
}))

describe('lib/support-core/user-ticket', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockPrisma.$transaction.mockImplementation(async (callback: any) =>
      callback(mockPrisma),
    )
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      userId: 'user-1',
      status: 'OPEN',
    })
    mockPrisma.supportTicket.create.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test Subject',
      message: 'Test message',
      type: 'GENERAL',
      status: 'OPEN',
      priority: 'MEDIUM',
      createdAt: new Date('2026-12-05T00:00:00Z'),
      updatedAt: new Date('2026-12-05T00:00:00Z'),
    })
    mockPrisma.supportConversation.create.mockResolvedValue({
      id: 'conv-1',
      conversationRef: '61'.repeat(16),
    })
    mockPrisma.supportMessage.create.mockResolvedValue({ id: 'msg-1' })
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.supportConversation.updateMany.mockResolvedValue({ count: 1 })
    mockPrisma.supportTicket.update.mockResolvedValue({})
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'super-admin-1' }])
    mockCreateNotification.mockResolvedValue({ id: 'notif-1' })
    mockSanitizeUserContent.mockImplementation((message: string) => message)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('findOpenUserConversation', () => {
    it('returns the open conversation with ticket fields', async () => {
      mockPrisma.supportConversation.findFirst.mockResolvedValue({
        id: 'conv-1',
        conversationRef: 'ref-abc',
        ticket: { id: 'ticket-1', status: 'OPEN', subject: 'Help' },
      })

      const result = await findOpenUserConversation(mockPrisma, 'user-1')

      expect(mockPrisma.supportConversation.findFirst).toHaveBeenCalledWith({
        where: {
          customerType: 'CUSTOMER',
          status: { in: ['OPEN', 'IN_PROGRESS'] },
          ticket: { userId: 'user-1' },
        },
        include: { ticket: { select: { id: true, status: true, subject: true } } },
        orderBy: { lastMessageAt: 'desc' },
      })
      expect(result).toEqual({
        ticketId: 'ticket-1',
        ticketStatus: 'OPEN',
        ticketSubject: 'Help',
        conversationId: 'conv-1',
        conversationRef: 'ref-abc',
      })
    })

    it('returns null when no open conversation exists', async () => {
      mockPrisma.supportConversation.findFirst.mockResolvedValue(null)

      const result = await findOpenUserConversation(mockPrisma, 'user-1')

      expect(result).toBeNull()
    })
  })

  describe('createUserTicket', () => {
    it('takes the advisory lock first, then creates ticket, conversation and message', async () => {
      mockPrisma.supportConversation.findFirst.mockResolvedValue(null)

      const result = await createUserTicket(mockPrisma, {
        userId: 'user-1',
        subject: 'Test Subject',
        message: 'Test message',
        type: 'GENERAL',
      })

      expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1)
      expect(mockPrisma.$executeRaw.mock.calls[0][0].toString()).toContain(
        'pg_advisory_xact_lock',
      )
      expect(mockPrisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        mockPrisma.supportTicket.create.mock.invocationCallOrder[0],
      )
      expect(mockPrisma.supportTicket.create).toHaveBeenCalledWith({
        data: {
          userId: 'user-1',
          subject: 'Test Subject',
          message: 'Test message',
          type: 'GENERAL',
          priority: 'MEDIUM',
          status: 'OPEN',
          escalationReason: null,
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
      expect(mockPrisma.supportConversation.create).toHaveBeenCalledWith({
        data: {
          ticketId: 'ticket-1',
          conversationRef: '61'.repeat(16),
          guestToken: null,
          customerType: 'CUSTOMER',
          assignedAdminId: null,
          status: 'OPEN',
          isReadByCustomer: false,
          isReadByAdmin: false,
        },
      })
      expect(mockPrisma.supportMessage.create).toHaveBeenCalledWith({
        data: {
          ticketId: 'ticket-1',
          senderType: 'CUSTOMER',
          senderId: 'user-1',
          message: 'Test message',
          isRead: false,
        },
      })
      expect(mockPrisma.supportConversation.update).toHaveBeenCalledWith({
        where: { ticketId: 'ticket-1' },
        data: { lastMessageAt: expect.any(Date) },
      })
      expect(result).toEqual({
        created: true,
        ticketId: 'ticket-1',
        conversationRef: '61'.repeat(16),
      })
    })

    it('returns created false with the existing conversation when one is open inside the transaction', async () => {
      mockPrisma.supportConversation.findFirst.mockResolvedValue({
        id: 'conv-existing',
        conversationRef: 'ref-existing',
        ticket: { id: 'ticket-existing', status: 'IN_PROGRESS', subject: 'Existing' },
      })

      const result = await createUserTicket(mockPrisma, {
        userId: 'user-1',
        subject: 'New Subject',
        message: 'New message',
        type: 'PAYMENT',
      })

      expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1)
      expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled()
      expect(mockPrisma.supportConversation.create).not.toHaveBeenCalled()
      expect(result).toEqual({
        created: false,
        existing: {
          ticketId: 'ticket-existing',
          ticketStatus: 'IN_PROGRESS',
          ticketSubject: 'Existing',
          conversationId: 'conv-existing',
          conversationRef: 'ref-existing',
        },
      })
    })

    it('includes escalationReason when provided', async () => {
      mockPrisma.supportConversation.findFirst.mockResolvedValue(null)
      await createUserTicket(mockPrisma, {
        userId: 'user-1',
        subject: 'Subject',
        message: 'Message',
        type: 'GENERAL',
        escalationReason: 'chloe:billing',
      })
      const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
      expect(createCall.escalationReason).toBe('chloe:billing')
    })

    it('a failure midway returns nothing created', async () => {
      mockPrisma.supportConversation.findFirst.mockResolvedValue(null)
      mockPrisma.supportMessage.create.mockRejectedValueOnce(new Error('write failed'))

      await expect(
        createUserTicket(mockPrisma, {
          userId: 'user-1',
          subject: 'Subject',
          message: 'Message',
          type: 'GENERAL',
        }),
      ).rejects.toThrow('write failed')

      expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    })
  })

  describe('appendUserMessage', () => {
    it('throws forbidden and writes nothing when userId does not match the ticket', async () => {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'other-user',
        status: 'OPEN',
      })

      await expect(
        appendUserMessage(mockPrisma, {
          userId: 'user-1',
          ticketId: 'ticket-1',
          conversationId: 'conv-1',
          message: 'hi',
          ticketSubject: 'Subj',
          allowReopen: false,
        }),
      ).rejects.toThrow('forbidden')

      expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
      expect(mockPrisma.supportConversation.updateMany).not.toHaveBeenCalled()
      expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    })

    it('throws forbidden when the conversation does not belong to the ticket', async () => {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'OPEN',
      })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
      mockPrisma.supportConversation.updateMany.mockResolvedValue({ count: 0 })

      await expect(
        appendUserMessage(mockPrisma, {
          userId: 'user-1',
          ticketId: 'ticket-1',
          conversationId: 'conv-other',
          message: 'hi',
          ticketSubject: 'Subj',
          allowReopen: false,
        }),
      ).rejects.toThrow('forbidden')

      expect(mockPrisma.supportConversation.updateMany).toHaveBeenCalledWith({
        where: { id: 'conv-other', ticketId: 'ticket-1' },
        data: expect.any(Object),
      })
    })

    it('throws TicketClosedError when ticket is CLOSED', async () => {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'CLOSED',
      })

      await expect(
        appendUserMessage(mockPrisma, {
          userId: 'user-1',
          ticketId: 'ticket-1',
          conversationId: 'conv-1',
          message: 'hi',
          ticketSubject: 'Subj',
          allowReopen: true,
        }),
      ).rejects.toThrow('Ticket is closed')
    })

    it('RESOLVED with allowReopen false returns skipped not_open', async () => {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'RESOLVED',
      })
      mockPrisma.supportMessage.count.mockResolvedValue(0)

      const result = await appendUserMessage(mockPrisma, {
        userId: 'user-1',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'hi',
        ticketSubject: 'Subj',
        allowReopen: false,
      })

      expect(result).toEqual({
        appended: false,
        skipped: 'not_open',
        priorCustomerMessageCount: 0,
      })
      expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
    })

    it('RESOLVED with allowReopen true reopens to OPEN', async () => {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'RESOLVED',
      })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      mockPrisma.supportMessage.findFirst.mockResolvedValue(null)

      const result = await appendUserMessage(mockPrisma, {
        userId: 'user-1',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'hi',
        ticketSubject: 'Subj',
        allowReopen: true,
      })

      expect(result.appended).toBe(true)
      expect(result.reopened).toBe(true)
      expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
        where: { id: 'ticket-1' },
        data: { status: 'OPEN', updatedAt: expect.any(Date) },
      })
      expect(mockPrisma.supportConversation.updateMany).toHaveBeenCalledWith({
        where: { id: 'conv-1', ticketId: 'ticket-1' },
        data: {
          lastMessageAt: expect.any(Date),
          isReadByAdmin: false,
          isReadByCustomer: true,
          status: 'OPEN',
        },
      })
    })

    it('OPEN and IN_PROGRESS keep their status', async () => {
      for (const status of ['OPEN', 'IN_PROGRESS']) {
        mockPrisma.supportTicket.findUnique.mockResolvedValue({
          id: 'ticket-1',
          userId: 'user-1',
          status,
        })
        mockPrisma.supportMessage.count.mockResolvedValue(0)
        mockPrisma.supportMessage.findFirst.mockResolvedValue(null)

        await appendUserMessage(mockPrisma, {
          userId: 'user-1',
          ticketId: 'ticket-1',
          conversationId: 'conv-1',
          message: 'hi',
          ticketSubject: 'Subj',
          allowReopen: false,
        })

        expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
          where: { id: 'ticket-1' },
          data: { status, updatedAt: expect.any(Date) },
        })
        expect(mockPrisma.supportConversation.updateMany).toHaveBeenCalledWith({
          where: { id: 'conv-1', ticketId: 'ticket-1' },
          data: {
            lastMessageAt: expect.any(Date),
            isReadByAdmin: false,
            isReadByCustomer: true,
            status,
          },
        })
        vi.clearAllMocks()
      }
    })

    it('caps at MAX_VISITOR_MESSAGES customer messages and appends nothing', async () => {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'OPEN',
      })
      mockPrisma.supportMessage.count.mockResolvedValue(100)

      const result = await appendUserMessage(mockPrisma, {
        userId: 'user-1',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'hi',
        ticketSubject: 'Subj',
        allowReopen: false,
      })

      expect(result.appended).toBe(false)
      expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
    })

    it('uses CUSTOMER sender type and the user id', async () => {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'OPEN',
      })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      mockPrisma.supportMessage.findFirst.mockResolvedValue(null)

      await appendUserMessage(mockPrisma, {
        userId: 'user-1',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'hi',
        ticketSubject: 'Subj',
        allowReopen: false,
      })

      expect(mockPrisma.supportMessage.create).toHaveBeenCalledWith({
        data: {
          ticketId: 'ticket-1',
          senderType: 'CUSTOMER',
          senderId: 'user-1',
          message: 'hi',
          isRead: false,
        },
      })
    })

    it('throws EmptyMessageError when empty after sanitising', async () => {
      mockSanitizeUserContent.mockReturnValue('')

      await expect(
        appendUserMessage(mockPrisma, {
          userId: 'user-1',
          ticketId: 'ticket-1',
          conversationId: 'conv-1',
          message: '   ',
          ticketSubject: 'Subj',
          allowReopen: false,
        }),
      ).rejects.toThrow('Message must not be empty')
    })

    it('notifies admins only when the latest earlier message was from staff', async () => {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'OPEN',
      })
      mockPrisma.supportMessage.count.mockResolvedValue(0)

      // latest earlier message is staff -> notify
      mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'ADMIN' })
      await appendUserMessage(mockPrisma, {
        userId: 'user-1',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'hi',
        ticketSubject: 'Subj',
        allowReopen: false,
      })
      expect(mockCreateNotification).toHaveBeenCalledTimes(2)

      vi.clearAllMocks()
      mockGetPrisma.mockReturnValue(mockPrisma)
      mockPrisma.$transaction.mockImplementation(async (callback: any) =>
        callback(mockPrisma),
      )
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'OPEN',
      })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'CUSTOMER' })
      await appendUserMessage(mockPrisma, {
        userId: 'user-1',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'hi',
        ticketSubject: 'Subj',
        allowReopen: false,
      })
      expect(mockCreateNotification).not.toHaveBeenCalled()
    })

    it('notification throwing still returns appended true', async () => {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'OPEN',
      })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'ADMIN' })
      mockCreateNotification.mockRejectedValueOnce(new Error('notification failed'))

      const result = await appendUserMessage(mockPrisma, {
        userId: 'user-1',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'hi',
        ticketSubject: 'Subj',
        allowReopen: false,
      })

      expect(result.appended).toBe(true)
      expect(mockCreateNotification).toHaveBeenCalledTimes(2)
    })

    it('admin lookup failure still returns appended true and logs only the ticket id', async () => {
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {})
      mockPrisma.supportTicket.findUnique.mockResolvedValue({
        id: 'ticket-1',
        userId: 'user-1',
        status: 'OPEN',
      })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'ADMIN' })
      mockPrisma.supportConversation.updateMany.mockResolvedValue({ count: 1 })
      mockPrisma.user.findMany.mockRejectedValueOnce(new Error('admin lookup failed'))

      const result = await appendUserMessage(mockPrisma, {
        userId: 'user-1',
        ticketId: 'ticket-1',
        conversationId: 'conv-1',
        message: 'hi',
        ticketSubject: 'Subj',
        allowReopen: false,
      })

      expect(result.appended).toBe(true)
      expect(mockCreateNotification).not.toHaveBeenCalled()
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('ticket-1'),
      )
      expect(consoleErrorSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('Subj'),
      )
      consoleErrorSpy.mockRestore()
    })
  })
})
