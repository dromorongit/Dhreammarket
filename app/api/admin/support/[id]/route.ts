import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { createNotification } from '@/lib/notifications'
import { createAuditLog, captureBeforeAfter } from '@/lib/audit-log'
import { isGuestTicket } from '@/lib/support-core/guest-ticket'

// PATCH /api/admin/support/[id] - Update ticket status and add admin reply
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const adminUser = await requireAdmin()
    if (adminUser instanceof NextResponse) {
      return adminUser
    }

    const { id } = await params
    const { status, priority, adminReply } = await request.json()

    // Verify ticket exists and fetch userId and guestToken for guest ticket check
    const existingTicket = await getPrisma().supportTicket.findUnique({
      where: { id },
      select: {
        id: true,
        subject: true,
        status: true,
        priority: true,
        adminReply: true,
        userId: true,
        guestToken: true,
        user: {
          select: {
            id: true,
            email: true,
          },
        },
      },
    })

    if (!existingTicket) {
      return NextResponse.json({ error: 'Ticket not found' }, { status: 404 })
    }

    // Block reopening CLOSED guest tickets
    const guestTicket = isGuestTicket({ userId: existingTicket.userId, guestToken: existingTicket.guestToken })
    if (guestTicket && existingTicket.status === 'CLOSED' && status && status !== existingTicket.status) {
      return NextResponse.json(
        {
          error: 'Closed guest tickets cannot be reopened. The customer needs to start a new request.',
          code: 'guest_ticket_closed',
        },
        { status: 409 }
      )
    }

    // Block admin replies on CLOSED guest tickets
    if (guestTicket && existingTicket.status === 'CLOSED' && typeof adminReply === 'string' && adminReply.trim() !== '') {
      return NextResponse.json(
        {
          error: 'Closed guest tickets cannot be replied to. The customer needs to start a new request.',
          code: 'guest_ticket_closed',
        },
        { status: 409 }
      )
    }

    const validTransitions: Record<string, string[]> = {
      OPEN: ['IN_PROGRESS', 'RESOLVED', 'CLOSED'],
      IN_PROGRESS: ['OPEN', 'RESOLVED', 'CLOSED'],
      RESOLVED: ['OPEN', 'CLOSED'],
      CLOSED: ['OPEN'],
    }

    if (status && status !== existingTicket.status) {
      const allowed = validTransitions[existingTicket.status]
      if (!allowed || !allowed.includes(status)) {
        return NextResponse.json(
          { error: `Cannot transition from ${existingTicket.status} to ${status}` },
          { status: 400 }
        )
      }
    }

    const updateData: any = {}
    if (status) updateData.status = status
    if (priority) updateData.priority = priority
    if (adminReply !== undefined) updateData.adminReply = adminReply

    // Update the ticket
    const ticket = await getPrisma().supportTicket.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        subject: true,
        message: true,
        type: true,
        status: true,
        priority: true,
        adminReply: true,
        updatedAt: true,
        user: {
          select: {
            id: true,
            email: true,
          },
        },
      },
    })

    // Sync conversation status with ticket status so customer-facing widget reflects changes
    const conversationStatus = updateData.status ?? existingTicket.status
    await getPrisma().supportConversation.updateMany({
      where: { ticketId: id },
      data: { status: conversationStatus },
    })

    // Create audit log for support ticket update
    const beforeSnapshot = { status: existingTicket.status, priority: existingTicket.priority, adminReply: existingTicket.adminReply }
    const afterSnapshot = { status: ticket.status, priority: ticket.priority, adminReply: ticket.adminReply }
    const { beforeData, afterData } = captureBeforeAfter(beforeSnapshot, afterSnapshot)

    if (beforeData !== afterData) {
      await createAuditLog({
        userId: adminUser.userId,
        userRole: adminUser.role,
        action: 'SUPPORT_TICKET_UPDATED',
        entityType: 'SUPPORT_TICKET',
        entityId: id,
        beforeData,
        afterData,
        ipAddress: request.headers.get('x-forwarded-for')?.split(',')[0] || request.headers.get('x-real-ip') || null,
      })
    }

    // Create notification for the user (only if user exists)
    if (ticket.user && status && status !== existingTicket.status) {
      const notificationMessage = `Your support ticket "${existingTicket.subject}" status has been updated to ${status}.`
      await createNotification(
        ticket.user.id,
        'SUPPORT_TICKET_STATUS_UPDATED',
        'Support Ticket Updated',
        notificationMessage
      )
    }

    if (ticket.user && adminReply && adminReply !== existingTicket.adminReply) {
      const notificationMessage = `Admin has replied to your support ticket: "${existingTicket.subject}"`
      await createNotification(
        ticket.user.id,
        'SUPPORT_TICKET_REPLIED',
        'Admin Reply Received',
        notificationMessage
      )
    }

    return NextResponse.json({ message: 'Ticket updated successfully', ticket: { ...ticket, guestToken: undefined, isGuest: guestTicket } })
  } catch (error) {
    console.error('Error updating support ticket:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
