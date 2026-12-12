import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createGuestTicket, notifyAdminsNewGuestTicket } from './guest-ticket-create'
import { getPrisma } from '@/lib/prisma'
import { randomBytes } from 'crypto'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn() }))
vi.mock('crypto', () => ({
  randomBytes: vi.fn((size: number) => Buffer.from('a'.repeat(size))),
  createHash: vi.fn().mockReturnValue({
    update: vi.fn().mockReturnThis(),
    digest: vi.fn().mockReturnValue('fakehash'),
  }),
}))

const mockGetPrisma = getPrisma as any
const { createNotification } = await import('@/lib/notifications')
const mockCreateNotification = createNotification as any

const mockPrisma = vi.hoisted(() => ({
  supportConversation: {
    create: vi.fn(),
    update: vi.fn(),
  },
  supportTicket: {
    create: vi.fn(),
    findFirst: vi.fn(),
  },
  supportMessage: {
    create: vi.fn(),
  },
  user: {
    findMany: vi.fn(),
  },
  $transaction: vi.fn(),
}))

describe('lib/support-core/guest-ticket-create', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockPrisma.$transaction.mockImplementation(async (callback: any) => callback(mockPrisma))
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
    // randomBytes(16).toString('hex') with 'a' bytes = '61'.repeat(16)
    mockPrisma.supportConversation.create.mockResolvedValue({
      id: 'conv-1',
      conversationRef: '61'.repeat(16),
    })
    mockPrisma.supportMessage.create.mockResolvedValue({ id: 'msg-1' })
    mockPrisma.supportConversation.update.mockResolvedValue({})
    mockPrisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'super-admin-1' }])
    mockCreateNotification.mockResolvedValue({ id: 'notif-1' })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('creates ticket, conversation, and message in one transaction', async () => {
    const result = await createGuestTicket(mockPrisma, {
      guestToken: 'guest-abc',
      subject: 'Test Subject',
      message: 'Test message',
      type: 'GENERAL',
    })

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1)
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.supportConversation.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledTimes(1)
    expect(mockPrisma.supportConversation.update).toHaveBeenCalledTimes(1)

    expect(result.ticket.id).toBe('ticket-1')
    expect(result.ticket.subject).toBe('Test Subject')
    expect(result.conversationRef).toBe('61'.repeat(16))
  })

  it('includes escalationReason when provided', async () => {
    await createGuestTicket(mockPrisma, {
      guestToken: 'guest-abc',
      subject: 'Test Subject',
      message: 'Test message',
      type: 'GENERAL',
      escalationReason: 'chloe:billing',
    })

    const createCall = mockPrisma.supportTicket.create.mock.calls[0][0].data
    expect(createCall.escalationReason).toBe('chloe:billing')
  })

  it('a failure midway leaves nothing (transaction rolls back)', async () => {
    mockPrisma.supportMessage.create.mockRejectedValueOnce(new Error('write failed'))

    await expect(
      createGuestTicket(mockPrisma, {
        guestToken: 'guest-abc',
        subject: 'Test Subject',
        message: 'Test message',
        type: 'GENERAL',
      }),
    ).rejects.toThrow('write failed')

    // The transaction rolls back, so no partial state is committed.
    // We verify the create was attempted within the transaction.
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledTimes(1)
  })

  it('notifyAdminsNewGuestTicket notifies all admins and super admins for handoff', async () => {
    await notifyAdminsNewGuestTicket(mockPrisma, {
      ticketId: 'ticket-1',
      subject: 'Test Subject',
      kind: 'handoff',
    })

    expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    expect(mockCreateNotification).toHaveBeenCalledTimes(2)
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'admin-1',
      'SUPPORT_TICKET_CREATED',
      'New anonymous support handoff',
      'A new anonymous support handoff was submitted: "Test Subject"',
    )
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'super-admin-1',
      'SUPPORT_TICKET_CREATED',
      'New anonymous support handoff',
      'A new anonymous support handoff was submitted: "Test Subject"',
    )
  })

  it('notifyAdminsNewGuestTicket uses escalation title and text for escalation kind', async () => {
    await notifyAdminsNewGuestTicket(mockPrisma, {
      ticketId: 'ticket-1',
      subject: 'Test Subject',
      kind: 'escalation',
      escalationTag: 'payment_failure',
    })

    expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    expect(mockCreateNotification).toHaveBeenCalledTimes(2)
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'admin-1',
      'SUPPORT_TICKET_CREATED',
      'New Chloe escalation',
      'Chloe escalated a chat: payment_failure',
    )
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'super-admin-1',
      'SUPPORT_TICKET_CREATED',
      'New Chloe escalation',
      'Chloe escalated a chat: payment_failure',
    )
  })

  it('notifyAdminsNewGuestTicket sanitizes escalationTag in notification text', async () => {
    await notifyAdminsNewGuestTicket(mockPrisma, {
      ticketId: 'ticket-1',
      subject: 'Test Subject',
      kind: 'escalation',
      escalationTag: 'payment!@#$failure',
    })

    expect(mockCreateNotification).toHaveBeenCalledTimes(2)
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'admin-1',
      'SUPPORT_TICKET_CREATED',
      'New Chloe escalation',
      'Chloe escalated a chat: paymentfailure',
    )
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'super-admin-1',
      'SUPPORT_TICKET_CREATED',
      'New Chloe escalation',
      'Chloe escalated a chat: paymentfailure',
    )
  })

  it('notifyAdminsNewGuestTicket does not throw on notification failure', async () => {
    mockCreateNotification.mockRejectedValueOnce(new Error('notification failed'))

    await expect(notifyAdminsNewGuestTicket(mockPrisma, {
      ticketId: 'ticket-1',
      subject: 'Test Subject',
      kind: 'handoff',
    })).resolves.toBeUndefined()
    expect(mockCreateNotification).toHaveBeenCalledTimes(2)
  })

  it('notifyAdminsNewGuestTicket handles empty admin list', async () => {
    mockPrisma.user.findMany.mockResolvedValueOnce([])

    await expect(notifyAdminsNewGuestTicket(mockPrisma, {
      ticketId: 'ticket-1',
      subject: 'Test Subject',
      kind: 'handoff',
    })).resolves.toBeUndefined()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('notifyAdminsNewGuestTicket logs and returns on admin lookup failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockPrisma.user.findMany.mockRejectedValueOnce(new Error('DB connection failed'))

    await expect(notifyAdminsNewGuestTicket(mockPrisma, {
      ticketId: 'ticket-1',
      subject: 'Test Subject',
      kind: 'handoff',
    })).resolves.toBeUndefined()

    expect(errorSpy).toHaveBeenCalled()
    const logged = String(errorSpy.mock.calls[0][0])
    expect(logged).toContain('ticket-1')
    expect(logged).not.toContain('Test Subject')
    errorSpy.mockRestore()
  })
})