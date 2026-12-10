import { describe, it, expect, vi, beforeEach } from 'vitest'
import { appendGuestMessage, EmptyMessageError, TicketClosedError, GUEST_SENDER_TYPE } from './guest-message'
import { createNotification } from '@/lib/notifications'

const mockCreateNotification = vi.mocked(createNotification)

const mockPrisma = {
  $transaction: vi.fn(),
  supportMessage: {
    count: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  supportTicket: {
    findUnique: vi.fn(),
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

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
}))

const baseInput = {
  ticketId: 'ticket-1',
  guestToken: 'guest-token-abc',
  message: 'I need help',
  conversationId: 'conv-1',
  ticketSubject: 'Help',
  ticketStatus: 'OPEN' as const,
  allowReopen: true,
}

describe('lib/support-core/guest-message', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma))
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
    mockPrisma.supportMessage.create.mockResolvedValue({ createdAt: new Date('2026-12-05T00:00:00Z') })
    mockPrisma.supportTicket.update.mockResolvedValue({})
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.user.findMany.mockResolvedValue([])
    mockPrisma.user.findUnique.mockResolvedValue({ role: 'ADMIN' })
    mockPrisma.adminSettings.findUnique.mockResolvedValue(null)
    mockPrisma.superAdminSettings.findFirst.mockResolvedValue(null)
    mockCreateNotification.mockResolvedValue(undefined)
  })

  it('first follow-up: prior=1 appends once and keeps the ticket status', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
    mockPrisma.supportMessage.count.mockResolvedValue(1)

    const result = await appendGuestMessage({ ...baseInput, ticketStatus: 'OPEN', allowReopen: true })

    expect(result.appended).toBe(true)
    expect(result.priorVisitorMessageCount).toBe(1)
    expect(result.visitorMessageCount).toBe(2)
    expect(result.status).toBe('OPEN')
    expect(result.reopened).toBe(false)
    expect(typeof result.time).toBe('string')

    expect(mockPrisma.supportTicket.findUnique).toHaveBeenCalledWith({
      where: { id: 'ticket-1' },
      select: { status: true },
    })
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
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('OPEN and IN_PROGRESS keep their status', async () => {
    for (const status of ['OPEN', 'IN_PROGRESS'] as const) {
      mockPrisma.supportTicket.findUnique.mockResolvedValue({ status })
      mockPrisma.supportMessage.count.mockResolvedValue(0)
      const result = await appendGuestMessage({ ...baseInput, ticketStatus: status, allowReopen: false })
      expect(result.appended).toBe(true)
      expect(result.priorVisitorMessageCount).toBe(0)
      expect(result.visitorMessageCount).toBe(1)
      expect(result.status).toBe(status)
      expect(result.reopened).toBe(false)
      expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
        where: { id: 'ticket-1' },
        data: { status, updatedAt: expect.any(Date) },
      })
    }
  })

  it('RESOLVED with allowReopen true reopens to OPEN', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'RESOLVED' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)

    const result = await appendGuestMessage({ ...baseInput, ticketStatus: 'RESOLVED', allowReopen: true })

    expect(result.appended).toBe(true)
    expect(result.priorVisitorMessageCount).toBe(0)
    expect(result.visitorMessageCount).toBe(1)
    expect(result.status).toBe('OPEN')
    expect(result.reopened).toBe(true)
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
      where: { id: 'ticket-1' },
      data: { status: 'OPEN', updatedAt: expect.any(Date) },
    })
  })

  it('RESOLVED with allowReopen false returns skipped not_open and creates nothing', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'RESOLVED' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)

    const result = await appendGuestMessage({ ...baseInput, ticketStatus: 'RESOLVED', allowReopen: false })

    expect(result.appended).toBe(false)
    expect(result.skipped).toBe('not_open')
    expect(result.priorVisitorMessageCount).toBe(0)
    expect(result.visitorMessageCount).toBe(0)
    expect(result.status).toBe('RESOLVED')
    expect(result.reopened).toBe(false)
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.update).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('CLOSED throws TicketClosedError', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'CLOSED' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)

    await expect(appendGuestMessage({ ...baseInput, ticketStatus: 'CLOSED', allowReopen: true })).rejects.toBeInstanceOf(
      TicketClosedError,
    )
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('cap at 100 appends nothing and reports the prior count', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
    mockPrisma.supportMessage.count.mockResolvedValue(100)

    const result = await appendGuestMessage({ ...baseInput, ticketStatus: 'OPEN', allowReopen: true })

    expect(result.appended).toBe(false)
    expect(result.priorVisitorMessageCount).toBe(100)
    expect(result.visitorMessageCount).toBe(100)
    expect(result.status).toBe('OPEN')
    expect(result.reopened).toBe(false)
    expect(result.message).toBe('Reply limit reached')

    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.update).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('unread flags are set on the conversation', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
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
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'super-admin-1' }])

    mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'ADMIN' })
    await appendGuestMessage(baseInput)
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    expect(mockCreateNotification).toHaveBeenCalledTimes(2)

    mockPrisma.user.findMany.mockClear()
    mockCreateNotification.mockClear()
    mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'GUEST' })
    await appendGuestMessage(baseInput)
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()

    mockPrisma.supportMessage.findFirst.mockResolvedValue(null)
    await appendGuestMessage(baseInput)
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('notification failure still returns appended true and logs ticket id only', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.supportMessage.findFirst.mockResolvedValue({ senderType: 'ADMIN' })
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }])
    mockCreateNotification.mockRejectedValue(new Error('notify failed'))

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await appendGuestMessage(baseInput)

    expect(result.appended).toBe(true)
    expect(errorSpy).toHaveBeenCalled()
    const logged = String(errorSpy.mock.calls[0][0])
    expect(logged).toContain('ticket-1')
    expect(logged).not.toContain('I need help')
    errorSpy.mockRestore()
  })

  it('transaction failure sends no notification and propagates the error', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    mockPrisma.$transaction.mockRejectedValue(new Error('DB connection failed'))

    await expect(appendGuestMessage(baseInput)).rejects.toThrow('DB connection failed')
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.update).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('status is read inside the transaction, not from the caller value', async () => {
    // Caller passes a stale RESOLVED status but the ticket is actually OPEN.
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)

    const result = await appendGuestMessage({ ...baseInput, ticketStatus: 'RESOLVED', allowReopen: false })

    expect(result.appended).toBe(true)
    expect(result.status).toBe('OPEN')
    expect(result.reopened).toBe(false)
    expect(mockPrisma.supportTicket.findUnique).toHaveBeenCalledWith({
      where: { id: 'ticket-1' },
      select: { status: true },
    })
  })

  it('throws EmptyMessageError when the message is empty after sanitization', async () => {
    const input = { ...baseInput, message: '<br>' }
    await expect(appendGuestMessage(input)).rejects.toBeInstanceOf(EmptyMessageError)
    expect(mockPrisma.supportMessage.count).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('redacts sensitive text before persisting', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({ status: 'OPEN' })
    mockPrisma.supportMessage.count.mockResolvedValue(0)
    await appendGuestMessage({ ...baseInput, message: 'card 4111111111111111, password=hunter2' })
    const createCall = mockPrisma.supportMessage.create.mock.calls[0][0]
    expect(createCall.data.message).toContain('[REDACTED_CARD]')
    expect(createCall.data.message).toContain('[REDACTED_PASSWORD]')
    expect(createCall.data.message).not.toContain('4111111111111111')
    expect(createCall.data.message).not.toContain('hunter2')
  })
})
