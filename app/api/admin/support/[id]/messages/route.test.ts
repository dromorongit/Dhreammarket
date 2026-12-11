import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { POST } from './route'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { createNotification } from '@/lib/notifications'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: vi.fn() }))
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: vi.fn(() => vi.fn(() => ({ success: true }))) }))

const mockGetPrisma = getPrisma as any
const mockRequireAdmin = requireAdmin as any
const mockCreateNotification = createNotification as any

const mockPrisma = vi.hoisted(() => ({
  supportTicket: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  supportMessage: {
    create: vi.fn(),
  },
  supportConversation: {
    updateMany: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
  },
}))

function buildRequest(opts: {
  body?: unknown
  headers?: Record<string, string>
}): NextRequest {
  const headers: Record<string, string> = {
    ...(opts.headers ?? {}),
  }
  return new NextRequest('http://localhost/api/admin/support/ticket-1/messages', {
    method: 'POST',
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
}

function paramsFor(id: string) {
  return { params: Promise.resolve({ id }) }
}

describe('POST /api/admin/support/[id]/messages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SUPPORT_CORE_MODE', 'on')
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' })
    mockCreateNotification.mockResolvedValue(undefined)
    mockPrisma.user.findUnique.mockResolvedValue({
      email: 'admin@example.com',
      profile: { firstName: 'Prudence', lastName: 'Admin' },
    })
    mockPrisma.supportMessage.create.mockResolvedValue({
      id: 'msg-1',
      senderType: 'ADMIN',
      senderId: 'admin-1',
      senderName: 'Prudence Admin',
      message: 'Test reply',
      isRead: false,
      createdAt: new Date('2026-12-10T00:00:00Z'),
    })
    mockPrisma.supportTicket.update.mockResolvedValue({})
    mockPrisma.supportConversation.updateMany.mockResolvedValue({})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns 401 when not authenticated', async () => {
    mockRequireAdmin.mockResolvedValue(
      NextResponse.json({ error: 'Authentication required' }, { status: 401 }),
    )
    const res = await POST(buildRequest({ body: { message: 'Hello' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(401)
  })

  it('returns 403 when not admin', async () => {
    mockRequireAdmin.mockResolvedValue(
      NextResponse.json({ error: 'Admin access required' }, { status: 403 }),
    )
    const res = await POST(buildRequest({ body: { message: 'Hello' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(403)
  })

  it('returns 400 when message is missing', async () => {
    const res = await POST(buildRequest({ body: {} }), paramsFor('ticket-1'))
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toBe('Message is required')
  })

  it('returns 400 when message is empty after sanitization', async () => {
    const res = await POST(buildRequest({ body: { message: '<br>' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toBe('Message must not be empty')
  })

  it('returns 404 when ticket not found', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue(null)
    const res = await POST(buildRequest({ body: { message: 'Hello' } }), paramsFor('ticket-999'))
    expect(res.status).toBe(404)
    const data = await res.json()
    expect(data.error).toBe('Ticket not found')
  })

  it('returns 409 when replying to a CLOSED guest ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      userId: null,
      guestToken: 'guest-token-abc',
    })

    const res = await POST(buildRequest({ body: { message: 'Hello' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(409)
    const data = await res.json()
    expect(data.error).toBe('This guest request is closed and cannot be replied to. The customer needs to start a new request.')
    expect(data.code).toBe('guest_ticket_closed')
    expect(mockPrisma.supportMessage.create).not.toHaveBeenCalled()
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.updateMany).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('allows replying to a RESOLVED guest ticket and reopens to OPEN', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'RESOLVED',
      userId: null,
      guestToken: 'guest-token-abc',
    })

    const res = await POST(buildRequest({ body: { message: 'Hello' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(201)
    const data = await res.json()
    expect(data.message.message).toBe('Test reply')
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ticket-1' },
        data: expect.objectContaining({ status: 'OPEN' }),
      }),
    )
  })

  it('keeps status OPEN when replying to an OPEN guest ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'OPEN',
      userId: null,
      guestToken: 'guest-token-abc',
    })

    const res = await POST(buildRequest({ body: { message: 'Hello' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(201)
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ticket-1' },
        data: expect.objectContaining({ status: 'OPEN' }),
      }),
    )
  })

  it('reopens a CLOSED customer ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      userId: 'user-123',
      guestToken: null,
    })

    const res = await POST(buildRequest({ body: { message: 'Hello' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(201)
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ticket-1' },
        data: expect.objectContaining({ status: 'OPEN' }),
      }),
    )
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'user-123',
      'SUPPORT_TICKET_REPLIED',
      'Admin Reply Received',
      expect.any(String),
    )
  })

  it('creates message with correct sender type for SUPER_ADMIN', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'super-admin-1', role: 'SUPER_ADMIN' })
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'OPEN',
      userId: 'user-123',
      guestToken: null,
    })

    const res = await POST(buildRequest({ body: { message: 'Hello' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(201)
    expect(mockPrisma.supportMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ senderType: 'SUPER_ADMIN' }),
      }),
    )
  })
})
