import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { PATCH } from './route'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { createNotification } from '@/lib/notifications'
import { createAuditLog, captureBeforeAfter } from '@/lib/audit-log'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/adminAuth', () => ({ requireAdmin: vi.fn() }))
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn() }))
vi.mock('@/lib/audit-log', () => ({ 
  createAuditLog: vi.fn(), 
  captureBeforeAfter: vi.fn((before: any, after: any) => ({ beforeData: before, afterData: after }))
}))

const mockGetPrisma = getPrisma as any
const mockRequireAdmin = requireAdmin as any
const mockCreateNotification = createNotification as any
const mockCreateAuditLog = createAuditLog as any
const mockCaptureBeforeAfter = captureBeforeAfter as any

const mockPrisma = vi.hoisted(() => ({
  supportTicket: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  supportConversation: {
    updateMany: vi.fn(),
  },
}))

function buildRequest(opts: {
  body?: unknown
  headers?: Record<string, string>
}): NextRequest {
  const headers: Record<string, string> = {
    ...(opts.headers ?? {}),
  }
  return new NextRequest('http://localhost/api/admin/support/ticket-1', {
    method: 'PATCH',
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
}

function paramsFor(id: string) {
  return { params: Promise.resolve({ id }) }
}

describe('PATCH /api/admin/support/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPrisma.mockReturnValue(mockPrisma)
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' })
    mockCreateNotification.mockResolvedValue(undefined)
    mockCreateAuditLog.mockResolvedValue(undefined)
    mockCaptureBeforeAfter.mockImplementation((before: any, after: any) => ({
      beforeData: before,
      afterData: after,
    }))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns 401 when not authenticated', async () => {
    mockRequireAdmin.mockResolvedValue(
      NextResponse.json({ error: 'Authentication required' }, { status: 401 }),
    )
    const res = await PATCH(buildRequest({}), paramsFor('ticket-1'))
    expect(res.status).toBe(401)
  })

  it('returns 403 when not admin', async () => {
    mockRequireAdmin.mockResolvedValue(
      NextResponse.json({ error: 'Admin access required' }, { status: 403 }),
    )
    const res = await PATCH(buildRequest({}), paramsFor('ticket-1'))
    expect(res.status).toBe(403)
  })

  it('returns 404 when ticket not found', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue(null)
    const res = await PATCH(buildRequest({ body: { status: 'RESOLVED' } }), paramsFor('ticket-999'))
    expect(res.status).toBe(404)
    const data = await res.json()
    expect(data.error).toBe('Ticket not found')
  })

  it('returns 409 when trying to reopen a CLOSED guest ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      priority: 'MEDIUM',
      adminReply: null,
      userId: null,
      guestToken: 'guest-token-abc',
      user: null,
    })

    const res = await PATCH(buildRequest({ body: { status: 'OPEN' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(409)
    const data = await res.json()
    expect(data.error).toBe('Closed guest tickets cannot be reopened. The customer needs to start a new request.')
    expect(data.code).toBe('guest_ticket_closed')
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.updateMany).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('allows priority change on a CLOSED guest ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      priority: 'MEDIUM',
      adminReply: null,
      userId: null,
      guestToken: 'guest-token-abc',
      user: null,
    })
    mockPrisma.supportTicket.update.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      priority: 'HIGH',
      adminReply: null,
      updatedAt: new Date(),
      user: null,
    })

    const res = await PATCH(buildRequest({ body: { priority: 'HIGH' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.message).toBe('Ticket updated successfully')
    expect(data.ticket.priority).toBe('HIGH')
    expect(data.ticket.status).toBe('CLOSED')
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ticket-1' },
        data: expect.objectContaining({ priority: 'HIGH' }),
      }),
    )
  })

  it('allows reopening a RESOLVED guest ticket to OPEN', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'RESOLVED',
      priority: 'MEDIUM',
      adminReply: null,
      userId: null,
      guestToken: 'guest-token-abc',
      user: null,
    })
    mockPrisma.supportTicket.update.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'OPEN',
      priority: 'MEDIUM',
      adminReply: null,
      updatedAt: new Date(),
      user: null,
    })

    const res = await PATCH(buildRequest({ body: { status: 'OPEN' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.ticket.status).toBe('OPEN')
  })

  it('allows reopening a CLOSED customer ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      priority: 'MEDIUM',
      adminReply: null,
      userId: 'user-123',
      guestToken: null,
      user: { id: 'user-123', email: 'user@example.com' },
    })
    mockPrisma.supportTicket.update.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'OPEN',
      priority: 'MEDIUM',
      adminReply: null,
      updatedAt: new Date(),
      user: { id: 'user-123', email: 'user@example.com' },
    })

    const res = await PATCH(buildRequest({ body: { status: 'OPEN' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.ticket.status).toBe('OPEN')
  })

  it('returns 400 for invalid status transition', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'OPEN',
      priority: 'MEDIUM',
      adminReply: null,
      userId: 'user-123',
      guestToken: null,
      user: { id: 'user-123', email: 'user@example.com' },
    })

    const res = await PATCH(buildRequest({ body: { status: 'INVALID_STATUS' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toContain('Cannot transition from OPEN to INVALID_STATUS')
  })

  it('returns 400 for invalid transition from RESOLVED to IN_PROGRESS', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'RESOLVED',
      priority: 'MEDIUM',
      adminReply: null,
      userId: 'user-123',
      guestToken: null,
      user: { id: 'user-123', email: 'user@example.com' },
    })

    const res = await PATCH(buildRequest({ body: { status: 'IN_PROGRESS' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toContain('Cannot transition from RESOLVED to IN_PROGRESS')
  })

  it('returns 409 when sending adminReply on a CLOSED guest ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      priority: 'MEDIUM',
      adminReply: null,
      userId: null,
      guestToken: 'guest-token-abc',
      user: null,
    })

    const res = await PATCH(buildRequest({ body: { adminReply: 'Admin response' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(409)
    const data = await res.json()
    expect(data.error).toBe('Closed guest tickets cannot be replied to. The customer needs to start a new request.')
    expect(data.code).toBe('guest_ticket_closed')
    expect(mockPrisma.supportTicket.update).not.toHaveBeenCalled()
    expect(mockPrisma.supportConversation.updateMany).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('response body never contains guestToken', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'OPEN',
      priority: 'MEDIUM',
      adminReply: null,
      userId: 'user-123',
      guestToken: 'guest-token-abc',
      user: { id: 'user-123', email: 'user@example.com' },
    })
    mockPrisma.supportTicket.update.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'IN_PROGRESS',
      priority: 'MEDIUM',
      adminReply: null,
      updatedAt: new Date(),
      user: { id: 'user-123', email: 'user@example.com' },
    })

    const res = await PATCH(buildRequest({ body: { status: 'IN_PROGRESS' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.ticket).toBeDefined()
    expect('guestToken' in data.ticket).toBe(false)
    expect(data.ticket.guestToken).toBeUndefined()
  })

  it('response includes isGuest: true for guest ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'OPEN',
      priority: 'MEDIUM',
      adminReply: null,
      userId: null,
      guestToken: 'guest-token-abc',
      user: null,
    })
    mockPrisma.supportTicket.update.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'IN_PROGRESS',
      priority: 'MEDIUM',
      adminReply: null,
      updatedAt: new Date(),
      user: null,
    })

    const res = await PATCH(buildRequest({ body: { status: 'IN_PROGRESS' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.ticket).toBeDefined()
    expect(data.ticket.isGuest).toBe(true)
    expect('guestToken' in data.ticket).toBe(false)
    expect(data.ticket.guestToken).toBeUndefined()
  })

  it('response includes isGuest: false for customer ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'OPEN',
      priority: 'MEDIUM',
      adminReply: null,
      userId: 'user-123',
      guestToken: null,
      user: { id: 'user-123', email: 'user@example.com' },
    })
    mockPrisma.supportTicket.update.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'IN_PROGRESS',
      priority: 'MEDIUM',
      adminReply: null,
      updatedAt: new Date(),
      user: { id: 'user-123', email: 'user@example.com' },
    })

    const res = await PATCH(buildRequest({ body: { status: 'IN_PROGRESS' } }), paramsFor('ticket-1'))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.ticket).toBeDefined()
    expect(data.ticket.isGuest).toBe(false)
    expect('guestToken' in data.ticket).toBe(false)
    expect(data.ticket.guestToken).toBeUndefined()
  })

  it('audit call receives no guestToken in beforeData or afterData', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'OPEN',
      priority: 'MEDIUM',
      adminReply: null,
      userId: 'user-123',
      guestToken: 'guest-token-abc',
      user: { id: 'user-123', email: 'user@example.com' },
    })
    mockPrisma.supportTicket.update.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'IN_PROGRESS',
      priority: 'HIGH',
      adminReply: 'Admin reply',
      updatedAt: new Date(),
      user: { id: 'user-123', email: 'user@example.com' },
    })

    await PATCH(buildRequest({ body: { status: 'IN_PROGRESS', priority: 'HIGH', adminReply: 'Admin reply' } }), paramsFor('ticket-1'))

    expect(mockCaptureBeforeAfter).toHaveBeenCalled()
    const captureCall = mockCaptureBeforeAfter.mock.calls[0]
    const beforeSnapshot = captureCall[0]
    const afterSnapshot = captureCall[1]
    expect(beforeSnapshot).not.toHaveProperty('guestToken')
    expect(afterSnapshot).not.toHaveProperty('guestToken')
    expect(Object.keys(beforeSnapshot)).toEqual(['status', 'priority', 'adminReply'])
    expect(Object.keys(afterSnapshot)).toEqual(['status', 'priority', 'adminReply'])
  })

  it('does not return 500 when sending non-string adminReply on a CLOSED guest ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      priority: 'MEDIUM',
      adminReply: null,
      userId: null,
      guestToken: 'guest-token-abc',
      user: null,
    })
    mockPrisma.supportTicket.update.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      priority: 'MEDIUM',
      adminReply: 123,
      updatedAt: new Date(),
      user: null,
    })

    const res = await PATCH(buildRequest({ body: { adminReply: 123 } }), paramsFor('ticket-1'))
    // Should not crash with 500; non-string adminReply passes the typeof check
    expect(res.status).not.toBe(500)
    expect(mockPrisma.supportTicket.update).toHaveBeenCalled()
  })

  it('does not return 500 when sending null adminReply on a CLOSED guest ticket', async () => {
    mockPrisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      priority: 'MEDIUM',
      adminReply: null,
      userId: null,
      guestToken: 'guest-token-abc',
      user: null,
    })
    mockPrisma.supportTicket.update.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Test',
      status: 'CLOSED',
      priority: 'MEDIUM',
      adminReply: null,
      updatedAt: new Date(),
      user: null,
    })

    const res = await PATCH(buildRequest({ body: { adminReply: null } }), paramsFor('ticket-1'))
    // Should not crash with 500; null adminReply passes the typeof check
    expect(res.status).not.toBe(500)
    expect(mockPrisma.supportTicket.update).toHaveBeenCalled()
  })
})
