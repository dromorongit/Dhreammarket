import { describe, it, expect, vi, beforeEach } from 'vitest'
import { appendGuestMessage, EmptyMessageError, GUEST_SENDER_TYPE } from './guest-message'

const mockPrisma = {
  $transaction: vi.fn(),
  supportMessage: {
    count: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  supportTicket: {
    update: vi.fn(),
  },
  supportConversation: {
    update: vi.fn(),
  },
  user: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
  adminSettings: {
    findUnique: vi.fn(),
  },
  superAdminSettings: {
    findFirst: vi.fn(),
  },
  notification: {
    create: vi.fn(),
  },
}

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => mockPrisma),
}))

const baseInput = {
  ticketId: 'ticket-1',
  guestToken: 'guest-token-abc',
  message: 'I need help',
  conversationId: 'conv-1',
  ticketSubject: 'Help',
  ticketStatus: 'OPEN' as const,
}

describe('lib/support-core/guest-message', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma))
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
    mockPrisma.supportMessage.create.mockResolvedValue({ createdAt: new Date('2026-12-05T00:00:00Z') })
    mockPrisma.supportTicket.update.mockResolvedValue({})
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.user.findMany.mockResolvedValue([])
    mockPrisma.user.findUnique.mockResolvedValue({ role: 'ADMIN' })
    mockPrisma.adminSettings.findUnique.mockResolvedValue(null)
    mockPrisma.superAdminSettings.findFirst.mockResolvedValue(null)
    mockPrisma.notification.create.mockResolvedValue({ id: 'notif-1' })
  })

  it('first follow-up: prior=1 appends once and keeps the ticket status', async () => {
    mockPrisma.supportMessage.count.mockResolvedValue(1)

    const result = await appendGuestMessage({ ...baseInput, ticketStatus: 'OPEN' })

    expect(result.appended).toBe(true)
    expect(result.priorVisitorMessageCount).toBe(1)
    expect(result.visitorMessageCount).toBe(2)
    expect(result.status).toBe('OPEN')
    expect(result.reopened).toBe(false)
    expect(typeof result.time).toBe('string')

    expect(mockPrisma.supportMessage.count).toHaveBeenCalledWith({
      where: { ticketId: 'ticket-1', senderType: GUEST_SENDER_TYPE },
    })
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledWith({
      data: {
        ticketId: 'ticket-1',
        senderType: GUEST_SENDER_TYPE,
        senderId: null,
        message: 'I need help',
        isRead: false,
      },
      select: { createdAt: true },
    })
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
      where: { id: 'ticket-1' },
      data: { status: 'OPEN', updatedAt: expect.any(Date) },
    })
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()
  })

  it('OPEN and IN_PROGRESS keep their status', async () => {
    for (const status of ['OPEN', 'IN_PROGRESS'] as const) {
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      const result = await appendGuestMessage({ ...baseInput, ticketStatus: status })
      expect(result.appended).toBe(true)
      expect(result.priorVisitorMessageCount).toBe(0)
      expect(result.visitorMessageCount).toBe(1)
      expect(result.status).toBe(status)
      expect(result.reopened).toBe(false)
    }
  })

  it('RESOLVED and CLOSED reopen to OPEN', async () => {
    for (const status of ['RESOLVED', 'CLOSED'] as const) {
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      const result = await appendGuestMessage({ ...baseInput, ticketStatus: status })
      expect(result.appended).toBe(true)
      expect(result.priorVisitorMessageCount).toBe(0)
      expect(result.visitorMessageCount).toBe(1)
      expect(result.status).toBe('OPEN')
      expect(result.reopened).toBe(true)
    }
  })

  it('cap at 100 appends nothing and reports the prior count', async () => {
    mockPrisma.supportMessage.count.mockResolvedValue(100)

    const result = await appendGuestMessage({ ...baseInput, ticketStatus: 'OPEN' })

    expect(result.appended).toBe(false)
    expect(result.priorVisitorMessageCount).toBe(100)
    expect(result.visitorMessageCount).toBe(100)
    expect(result.status).toBe('OPEN')
    expect(result.reopened).toBe(false)
    expect(result.message).toBe('Reply limit reached')

    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.update).not.toHaveBeenCalled()
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()
  })

  it('unread flags are set on the conversation', async () => {
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    await appendGuestMessage(baseInput)

    expect(mockPrisma.supportConversation.update).toHaveBeenCalledWith({
      where: { id: 'conv-1' },
      data: {
        lastMessageAt: expect.any(Date),
        status: 'OPEN',
        isReadByAdmin: false,
        isReadByCustomer: true,
      },
    })
  })

  it('notifies admins only when the latest message is from staff', async () => {
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'super-admin-1' }])

    mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'ADMIN' })
    await appendGuestMessage(baseInput)
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(2)

    mockPrisma.user.findMany.mockClear()
    mockPrisma.notification.create.mockClear()
    mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'GUEST' })
    await appendGuestMessage(baseInput)
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()

    mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
    await appendGuestMessage(baseInput)
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()
  })

  it('transaction failure sends no notification and propagates the error', async () => {
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.$transaction.mockRejectedValue(new Error('DB connection failed'))

    await expect(appendGuestMessage(baseInput)).rejects.toThrow('DB connection failed')
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.update).not.toHaveBeenCalled()
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()
  })

  it('throws EmptyMessageError when the message is empty after sanitization', async () => {
    const input = { ...baseInput, message: '<br>' }
    await expect(appendGuestMessage(input)).rejects.toBeInstanceOf(EmptyMessageError)
    expect(mockPrisma.supportMessage.count).not.toHaveBeenCalled()
    expect(mockPrisma.notification.create).not.toHaveBeenCalled()
  })

  it('redacts sensitive text before persisting', async () => {
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    await appendGuestMessage({ ...baseInput, message: 'card 4111111111111111, password=hunter2' })
    const createCall = mockPrisma.supportMessage.create.mock.calls[0][0]
    expect(createCall.data.message).toContain('[REDACTED_CARD]')
    expect(createCall.data.message).toContain('[REDACTED_PASSWORD]')
    expect(createCall.data.message).not.toContain('4111111111111111')
    expect(createCall.data.message).not.toContain('hunter2')
  })
})
