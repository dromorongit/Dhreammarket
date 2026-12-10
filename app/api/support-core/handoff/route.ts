import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { PrismaClient } from '@prisma/client'
import { randomBytes } from 'crypto'

type TxClient = Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$use' | '$extends'>
import {
  isSupportCoreAccessAllowed,
  supportCoreNotFound,
  isSameOrigin,
  isLoggedIn,
  getGuaranteedClientIp,
  supportCoreRateLimit,
} from '@/lib/support-core/proxy'
import { sanitizeUserContent } from '@/lib/sanitize'
import { createNotification } from '@/lib/notifications'
import { checkRateLimit } from '@/lib/rate-limit'
import { redactSensitiveText } from '@/lib/support-core/redact'

export const dynamic = 'force-dynamic'

export const MAX_HANDOFFS_PER_DAY = 5

// Global daily handoff backstop: caps all handoffs across every guest/IP so a
// single exhausted guest or shared NAT cannot be used to keep submitting.
export const MAX_GLOBAL_HANDOFFS_PER_DAY = 100

// Max new handoff tickets per client IP per 24 hours. A null IP is never
// capped (no shared 'unknown' bucket), and ticket reuse never counts.
export const MAX_HANDOFFS_PER_IP_PER_DAY = 10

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

function isP2002(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    (error as Record<string, unknown>).code === 'P2002'
  )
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

// Reuse an existing ticket only when it is OPEN or IN_PROGRESS. Never change
// its status (no IN_PROGRESS -> OPEN downgrade) and never reopen RESOLVED or
// CLOSED tickets here: those get a brand new ticket instead.
// `existing` must be pre-fetched. Returns null when there is no reusable ticket.
async function reuseOpenTicket(
  prisma: ReturnType<typeof getPrisma>,
  existing: {
    id: string
    status: string
    subject: string
    message: string
    type: string
    priority: string
    createdAt: Date
    updatedAt: Date
    conversation: { id: string; conversationRef: string } | null
  },
  message: string,
): Promise<{ ticket: unknown; conversationRef: string | null; reopened: boolean } | null> {
  if (existing.status !== 'OPEN' && existing.status !== 'IN_PROGRESS') return null

  if (existing.conversation) {
    await prisma.supportConversation.update({
      where: { id: existing.conversation.id },
      data: { lastMessageAt: new Date(), isReadByAdmin: false },
    })
  }

  // Mark the ticket unread for admins without changing its status (no reopen
  // here: reuse only touches OPEN/IN_PROGRESS tickets and never flips status).
  await prisma.supportTicket.update({
    where: { id: existing.id },
    data: { isReadByAdmin: false, updatedAt: new Date() },
  })

  await prisma.supportMessage.create({
    data: {
      ticketId: existing.id,
      senderType: 'GUEST',
      senderId: null,
      message,
      isRead: false,
    },
  })

  const adminUsers = await prisma.user.findMany({
    where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
    select: { id: true },
  })
  const displaySubject = existing.subject || 'Support handoff'
  for (const admin of adminUsers) {
    try {
      await createNotification(
        admin.id,
        'SUPPORT_TICKET_CREATED',
        'Support ticket reused',
        `A support ticket was reused: "${displaySubject}"`,
      )
    } catch (error) {
      console.error(`Failed to send support notification for ticket ${existing.id}`, error)
    }
  }

  return {
    ticket: {
      id: existing.id,
      subject: existing.subject,
      message: existing.message,
      type: existing.type,
      status: existing.status,
      priority: existing.priority,
      createdAt: existing.createdAt,
      updatedAt: existing.updatedAt,
    },
    conversationRef: existing.conversation?.conversationRef ?? null,
    reopened: false,
  }
}

// POST /api/support-core/handoff — anonymous handoff into the existing admin inbox.
// Creates (or reuses) a guest SupportTicket, SupportConversation and first message,
// notifies admins in-app. Ticket creation is wrapped in a transaction so a
// midway failure leaves no partial ticket.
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

  const requestId = randomBytes(8).toString('hex')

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

    // Fetch the existing ticket once. Reuse only an OPEN or IN_PROGRESS ticket,
    // never changing its status. RESOLVED or CLOSED tickets fall through to a
    // brand new ticket below.
    const existing = await prisma.supportTicket.findFirst({
      where: { guestToken },
      include: { conversation: true },
    })
    const reused = existing ? await reuseOpenTicket(prisma, existing, message) : null
    if (reused) {
      const response = NextResponse.json(
        {
          message: 'Support ticket reused',
          ticket: reused.ticket,
          conversationRef: reused.conversationRef,
          customerType: 'GUEST',
          contacts: SUPPORT_CONTACTS,
          reopened: false,
        },
        { status: 200 },
      )
      if (isNew) setGuestTokenCookie(response, guestToken)
      return response
    }

    // Determine the token for the new ticket. An existing RESOLVED/CLOSED
    // ticket is never reused: issue a fresh guest token and a fresh cookie.
    let newToken = guestToken
    let setCookie = isNew
    if (existing) {
      newToken = randomBytes(32).toString('hex')
      setCookie = true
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

    // Cap handoffs per day per guest (on the token being used for the new ticket).
    const todayCount = await prisma.supportTicket.count({
      where: { guestToken: newToken, createdAt: { gte: todayStart } },
    })
    if (todayCount >= MAX_HANDOFFS_PER_DAY) {
      return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429 })
    }

    // Cap new tickets per client IP per 24 hours: counts only when a new
    // ticket is about to be created (reuse skips this), and a null IP is
    // never capped as a shared 'unknown' bucket.
    if (ip) {
      const ipCap = checkRateLimit(`${ip}:handoff:ip-daily`, {
        windowMs: 24 * 60 * 60 * 1000,
        maxRequests: MAX_HANDOFFS_PER_IP_PER_DAY,
      })
      if (!ipCap.success) {
        return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429 })
      }
    }

    let conversationRef: string | null = null
    type HandoffTicket = {
      id: string
      subject: string
      message: string
      type: string
      status: string
      priority: string
      createdAt: Date
      updatedAt: Date
    }
    let ticket: HandoffTicket | null = null
    try {
      ;({ ticket, conversationRef } = await prisma.$transaction(async (tx) => {
        const createdTicket = await tx.supportTicket.create({
          data: {
            userId: null,
            subject: subject || 'Support handoff',
            message,
            type: type as any,
            priority: 'MEDIUM',
            status: 'OPEN',
            guestToken: newToken,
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
          newToken,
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
      }))

      // Notify ADMIN and SUPER_ADMIN users in-app, respecting notifySupportTickets
      // (enforced inside createNotification -> shouldSendNotification).
      // Side effects run after the transaction commits. Best-effort: a
      // notification failure never changes the response.
      const adminUsers = await prisma.user.findMany({
        where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
        select: { id: true },
      })
      const displaySubject = subject || 'Support handoff'
      for (const admin of adminUsers) {
        try {
          await createNotification(
            admin.id,
            'SUPPORT_TICKET_CREATED',
            'New anonymous support handoff',
            `A new anonymous support handoff was submitted: "${displaySubject}"`,
          )
        } catch (error) {
          console.error(`Failed to send support notification for ticket ${ticket?.id}`, error)
        }
      }
    } catch (error) {
      // A concurrent create can hit the unique guestToken constraint (P2002).
      // Re-read and reuse the ticket another request just created, but only if
      // that ticket is open (OPEN or IN_PROGRESS). Reuse appends the message
      // and never changes the ticket status.
      if (isP2002(error)) {
        const reFound = await prisma.supportTicket.findFirst({
          where: { guestToken: newToken },
          include: { conversation: true },
        })
        if (reFound && (reFound.status === 'OPEN' || reFound.status === 'IN_PROGRESS')) {
          const reused = await reuseOpenTicket(prisma, reFound, message)
          if (!reused) throw error
          const response = NextResponse.json(
            {
              message: 'Support ticket reused',
              ticket: reused.ticket,
              conversationRef: reused.conversationRef,
              customerType: 'GUEST',
              contacts: SUPPORT_CONTACTS,
              reopened: false,
            },
            { status: 200 },
          )
          if (isNew) setGuestTokenCookie(response, newToken)
          return response
        }
      }
      throw error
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
    if (setCookie) setGuestTokenCookie(response, newToken)
    return response
  } catch (error) {
    const err = error as Error
    console.error(`support handoff failed [${requestId}]: ${err.name ?? 'Error'}`, err)
    return NextResponse.json(
      { error: 'Unable to process support request. Please try again later.', requestId },
      { status: 502 },
    )
  }
}
