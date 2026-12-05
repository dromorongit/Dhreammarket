import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { randomBytes } from 'crypto'
import {
  isSupportCoreAccessAllowed,
  supportCoreNotFound,
  isSameOrigin,
  isLoggedIn,
  getGuaranteedClientIp,
  supportCoreRateLimit,
  buildProxyHeaders,
  forwardToBackend,
  SUPPORT_CORE_PATHS,
} from '@/lib/support-core/proxy'
import { sanitizeUserContent } from '@/lib/sanitize'
import { createNotification } from '@/lib/notifications'
import { redactSensitiveText } from '@/lib/support-core/redact'

export const dynamic = 'force-dynamic'

export const MAX_HANDOFFS_PER_DAY = 5

// Global daily handoff backstop: caps all handoffs across every guest/IP so a
// single exhausted guest or shared NAT cannot be used to keep submitting.
export const MAX_GLOBAL_HANDOFFS_PER_DAY = 100

// Honeypot fields: real visitors never fill these; a non-empty value indicates a bot.
const HONEYPOT_FIELDS = ['website', 'url', 'hp', 'confirm']

const VALID_TYPES = ['GENERAL', 'PAYMENT', 'ORDER', 'VENDOR', 'ACCOUNT', 'TECHNICAL', 'REPORT']

// Official support contacts returned to the visitor after a handoff.
export const SUPPORT_CONTACTS = {
  email: 'support@dhreamarket.com',
  phones: ['+233 59 652 2239', '+233 27 935 4362'],
  whatsapp: '+44 7869 840464',
}

async function getGuestToken(request: NextRequest): Promise<{ token: string | null; isNew: boolean }> {
  const guestToken = request.cookies.get('support_guest_token')?.value || null
  if (guestToken) return { token: guestToken, isNew: false }
  const newToken = randomBytes(32).toString('hex')
  return { token: newToken, isNew: true }
}

function setGuestTokenCookie(response: NextResponse, token: string) {
  response.cookies.set('support_guest_token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 365,
    path: '/',
  })
}

function hasHoneypot(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const obj = body as Record<string, unknown>
  for (const field of HONEYPOT_FIELDS) {
    const value = obj[field]
    if (value !== undefined && value !== null) {
      if (typeof value === 'string' && value.trim().length > 0) return true
      if (typeof value !== 'string') return true
    }
  }
  return false
}

async function createConversationForTicket(ticketId: string, guestToken?: string) {
  const prisma = getPrisma()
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

// POST /api/support-core/handoff — anonymous handoff into the existing admin inbox.
// Creates a guest SupportTicket, SupportConversation and first message, notifies
// admins in-app, then best-effort calls the backend handoff. A backend failure
// never loses the site ticket.
export async function POST(request: NextRequest) {
  if (!(await isSupportCoreAccessAllowed(request))) return supportCoreNotFound()

  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (isLoggedIn(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const ip = getGuaranteedClientIp(request.headers)
  const rateLimit = supportCoreRateLimit(ip, 'handoff')
  if (rateLimit.success !== true) return rateLimit.response

  try {
    const { token: guestToken, isNew } = await getGuestToken(request)
    if (!guestToken) {
      return NextResponse.json({ error: 'Unable to identify session' }, { status: 400 })
    }

    const body = ((await request.json()) as Record<string, unknown>) ?? {}

    if (hasHoneypot(body)) {
      return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    }

    const rawMessage = typeof body.message === 'string' ? body.message : ''
    const rawSubject = typeof body.subject === 'string' ? body.subject : ''
    const type = typeof body.type === 'string' && VALID_TYPES.includes(body.type) ? body.type : 'GENERAL'

    const subject = redactSensitiveText(sanitizeUserContent(rawSubject, { maxLength: 200 }))
    const message = redactSensitiveText(sanitizeUserContent(rawMessage, { maxLength: 5000 }))

    if (message.length < 1) {
      return NextResponse.json({ error: 'Message must not be empty' }, { status: 400 })
    }

    const prisma = getPrisma()

    // Reuse an open conversation for the same guest instead of duplicating tickets.
    const existingConversation = await prisma.supportConversation.findFirst({
      where: {
        customerType: 'GUEST',
        status: { in: ['OPEN', 'IN_PROGRESS'] },
        guestToken,
      },
      include: {
        ticket: {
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
        },
      },
      orderBy: { lastMessageAt: 'desc' },
    })

    if (existingConversation) {
      const response = NextResponse.json(
        {
          message: 'Conversation already in progress',
          ticket: existingConversation.ticket,
          conversationRef: existingConversation.conversationRef,
          customerType: existingConversation.customerType,
          contacts: SUPPORT_CONTACTS,
        },
        { status: 200 },
      )
      if (isNew) setGuestTokenCookie(response, guestToken)
      return response
    }

    // Global daily handoff cap as a backstop across all guests and IPs.
    const todayStart = new Date()
    todayStart.setUTCHours(0, 0, 0, 0)
    const globalTodayCount = await prisma.supportTicket.count({
      where: { createdAt: { gte: todayStart } },
    })
    if (globalTodayCount >= MAX_GLOBAL_HANDOFFS_PER_DAY) {
      return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429 })
    }

    // Cap handoffs per day per guest.
    const todayCount = await prisma.supportTicket.count({
      where: { guestToken, createdAt: { gte: todayStart } },
    })
    if (todayCount >= MAX_HANDOFFS_PER_DAY) {
      return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429 })
    }

    const ticket = await prisma.supportTicket.create({
      data: {
        userId: null,
        subject: subject || 'Support handoff',
        message,
        type: type as any,
        priority: 'MEDIUM',
        status: 'OPEN',
        guestToken,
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

    const conversationRef = await createConversationForTicket(ticket.id, guestToken)

    await prisma.supportMessage.create({
      data: {
        ticketId: ticket.id,
        senderType: 'GUEST',
        senderId: null,
        message,
        isRead: false,
      },
    })

    await prisma.supportConversation.update({
      where: { ticketId: ticket.id },
      data: { lastMessageAt: new Date() },
    })

    // Notify ADMIN and SUPER_ADMIN users in-app, respecting notifySupportTickets
    // (enforced inside createNotification -> shouldSendNotification).
    const adminUsers = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    })
    const displaySubject = subject || 'Support handoff'
    for (const admin of adminUsers) {
      await createNotification(
        admin.id,
        'SUPPORT_TICKET_CREATED',
        'New anonymous support handoff',
        `A new anonymous support handoff was submitted: "${displaySubject}"`,
      )
    }

    // Call the backend handoff with a fixed reason, never the visitor's text.
    // A backend failure must not lose the site ticket, so errors are swallowed.
    try {
      const ip = getGuaranteedClientIp(request.headers)
      const headers = buildProxyHeaders(ip, {
        'X-S2S-Secret': process.env.SUPPORT_CORE_S2S_SECRET ?? '',
      })
      await forwardToBackend(SUPPORT_CORE_PATHS.handoff, {
        reason: 'anonymous_handoff',
        summary: `Anonymous support handoff ticket ${ticket.id}`,
        session_id: null,
      }, headers)
    } catch {
      // Backend unavailable: site ticket already created, do not lose it.
    }

    const response = NextResponse.json(
      {
        message: 'Support handoff created successfully',
        ticket,
        conversationRef,
        customerType: 'GUEST',
        contacts: SUPPORT_CONTACTS,
      },
      { status: 201 },
    )
    setGuestTokenCookie(response, guestToken)
    return response
  } catch (error) {
    console.error('Error creating support handoff:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
