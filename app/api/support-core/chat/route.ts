import { NextRequest, NextResponse } from 'next/server'
import { createHash, randomBytes } from 'crypto'
import { getPrisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rate-limit'
import {
  isSupportCoreAccessAllowed,
  supportCoreNotFound,
  isSameOrigin,
  getGuaranteedClientIp,
  supportCoreRateLimit,
  readJsonBody,
  buildProxyHeaders,
  forwardToBackend,
  relayBackendResponse,
  getSessionTokenFromRequest,
  SUPPORT_CORE_PATHS,
  safeError,
} from '@/lib/support-core/proxy'
import { resolveSupportIdentity, supportIdentityKey } from '@/lib/support-core/identity'
import { SUPPORT_CONTACTS } from '@/lib/support-core/contacts'
import { isWithinSupportHours, SUPPORT_HOURS_TEXT } from '@/lib/support-core/support-hours'
import { findOpenGuestTicket, appendGuestMessage, EmptyMessageError, TicketClosedError } from '@/lib/support-core/guest-message'
import { createGuestTicket, notifyAdminsNewGuestTicket } from '@/lib/support-core/guest-ticket-create'
import { findOpenUserConversation, appendUserMessage, createUserTicket } from '@/lib/support-core/user-ticket'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const FIRST_FOLLOWUP_TEXT = "I've added this to your request for our team."
const ALREADY_WITH_TEAM_TEXT = `This is already with our team. You can reach us at ${SUPPORT_CONTACTS.email} or on WhatsApp ${SUPPORT_CONTACTS.whatsapp}, Mon–Fri 9–6 GMT.`

// Appended to the first follow-up acknowledgement when the request arrives
// outside support hours. The second acknowledgement and any cap text stay
// unchanged; inside support hours nothing is appended.
const OFFLINE_SUFFIX = ` Our team is offline right now (${SUPPORT_HOURS_TEXT}). You can also reach us at ${SUPPORT_CONTACTS.email} or on WhatsApp ${SUPPORT_CONTACTS.whatsapp}.`

// Max new tickets per client IP per 24 hours (same as handoff).
const MAX_HANDOFFS_PER_IP_PER_DAY = 10

// Per-user chat rate limit: 30 requests per 60 seconds.
const USER_CHAT_RATE_LIMIT_CONFIG = { windowMs: 60 * 1000, maxRequests: 30 }

// Per-user daily escalation cap: 5 new tickets per 24 hours.
const MAX_USER_ESCALATIONS_PER_DAY = 5
const USER_ESCALATION_DAILY_CONFIG = { windowMs: 24 * 60 * 60 * 1000, maxRequests: MAX_USER_ESCALATIONS_PER_DAY }

function generateTraceId(): string {
  return createHash('sha256').update(`${Date.now()}-${Math.random()}`).digest('hex').slice(0, 32)
}

function guestCookie(request: NextRequest): string | null {
  return request.cookies.get('support_guest_token')?.value || null
}

function sanitizeTagOrTraceId(value: string | undefined): string {
  if (!value || typeof value !== 'string') return 'unknown'
  const sanitized = value.replace(/[^a-zA-Z0-9_:-]/g, '')
  return sanitized.length > 0 && sanitized.length <= 64 ? sanitized : 'unknown'
}

async function hasAnyTicketForToken(guestToken: string): Promise<boolean> {
  const prisma = getPrisma()
  const ticket = await prisma.supportTicket.findFirst({
    where: { guestToken },
    select: { id: true },
  })
  return !!ticket
}

export async function POST(request: NextRequest) {
  if (!(await isSupportCoreAccessAllowed(request))) return supportCoreNotFound()

  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const identity = await resolveSupportIdentity(request)
  if (identity.kind === 'denied') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const ip = getGuaranteedClientIp(request.headers)
  const rateLimit = supportCoreRateLimit(ip, 'chat')
  if (rateLimit.success !== true) return rateLimit.response

  // Per-user rate limit for logged-in users: check before any database call.
  if (identity.kind === 'user') {
    const userKey = supportIdentityKey(identity)
    if (userKey) {
      const userRateLimit = checkRateLimit(`${userKey}:chat`, USER_CHAT_RATE_LIMIT_CONFIG)
      if (!userRateLimit.success) {
        const response = NextResponse.json(
          { error: 'Too many requests. Please try again later.' },
          { status: 429 }
        )
        response.headers.set('X-RateLimit-Limit', String(userRateLimit.limit))
        response.headers.set('X-RateLimit-Remaining', '0')
        response.headers.set('X-RateLimit-Reset', String(userRateLimit.resetTime))
        response.headers.set('Retry-After', String(Math.ceil((userRateLimit.resetTime! - Date.now()) / 1000)))
        return response
      }
    }
  }

  const bodyResult = await readJsonBody(request)
  if (!bodyResult.ok) return bodyResult.response
  const body = bodyResult.body as Record<string, unknown>

  if (body.session_id !== undefined && typeof body.session_id !== 'string') {
    return NextResponse.json({ error: 'session_id must be a string' }, { status: 400 })
  }
  if (typeof body.message !== 'string' || body.message.length < 1 || body.message.length > 4000) {
    return NextResponse.json({ error: 'message must be a string between 1 and 4000 characters' }, { status: 400 })
  }
  if (body.conversation_id !== undefined && typeof body.conversation_id !== 'string') {
    return NextResponse.json({ error: 'conversation_id must be a string' }, { status: 400 })
  }

  const guestToken = guestCookie(request)
  let gateResponse: NextResponse | null = null

  // Guest identity only: run the open-ticket gate. A logged-in user skips the
  // gate entirely; the owner will add the user gate here in a later task.
  if (identity.kind === 'guest' && guestToken) {
    try {
      const ticketWithConversation = await findOpenGuestTicket(guestToken)
      if (ticketWithConversation && ticketWithConversation.conversation) {
        const ticket = ticketWithConversation
        const conversation = ticketWithConversation.conversation

        const result = await appendGuestMessage({
          ticketId: ticket.id,
          guestToken,
          message: body.message,
          conversationId: conversation.id,
          ticketSubject: ticket.subject,
          ticketStatus: ticket.status,
          allowReopen: false,
        })

        // A skipped (not open) ticket falls through to the normal backend forward.
        if (result.skipped === 'not_open') {
          gateResponse = null
        } else if (!result.appended) {
          gateResponse = NextResponse.json({
            message: ALREADY_WITH_TEAM_TEXT,
            action: 'ANSWER',
            reasonCode: 'ANSWERED',
            traceId: generateTraceId(),
            gated: true,
          })
        } else {
          let replyText: string
          if (result.priorVisitorMessageCount <= 1) {
            replyText = isWithinSupportHours(new Date())
              ? FIRST_FOLLOWUP_TEXT
              : FIRST_FOLLOWUP_TEXT + OFFLINE_SUFFIX
          } else {
            replyText = ALREADY_WITH_TEAM_TEXT
          }
          gateResponse = NextResponse.json({
            message: replyText,
            action: 'ANSWER',
            reasonCode: 'ANSWERED',
            traceId: generateTraceId(),
            gated: true,
          })
        }
      }
    } catch (error) {
      if (error instanceof EmptyMessageError) {
        return NextResponse.json({ error: 'Message must not be empty' }, { status: 400 })
      }
      // A closed ticket is terminal: fall through to the backend forward,
      // same as a skipped (not open) ticket.
      if (error instanceof TicketClosedError) {
        gateResponse = null
      } else {
        return safeError('Upstream unavailable. Please try again later.', 502)
      }
    }
  }

  // User identity: open-ticket gate using findOpenUserConversation + appendUserMessage.
  if (identity.kind === 'user') {
    try {
      const openConversation = await findOpenUserConversation(getPrisma(), identity.userId)
      if (openConversation) {
        const result = await appendUserMessage(getPrisma(), {
          userId: identity.userId,
          ticketId: openConversation.ticketId,
          conversationId: openConversation.conversationId,
          message: body.message,
          ticketSubject: openConversation.ticketSubject,
          allowReopen: false,
        })

        // A skipped (not open) ticket falls through to the normal backend forward.
        if (result.skipped === 'not_open') {
          gateResponse = null
        } else if (!result.appended) {
          gateResponse = NextResponse.json({
            message: ALREADY_WITH_TEAM_TEXT,
            action: 'ANSWER',
            reasonCode: 'ANSWERED',
            traceId: generateTraceId(),
            gated: true,
          })
        } else {
          let replyText: string
          if (result.priorCustomerMessageCount !== undefined && result.priorCustomerMessageCount <= 1) {
            replyText = isWithinSupportHours(new Date())
              ? FIRST_FOLLOWUP_TEXT
              : FIRST_FOLLOWUP_TEXT + OFFLINE_SUFFIX
          } else {
            replyText = ALREADY_WITH_TEAM_TEXT
          }
          gateResponse = NextResponse.json({
            message: replyText,
            action: 'ANSWER',
            reasonCode: 'ANSWERED',
            traceId: generateTraceId(),
            gated: true,
          })
        }
      }
    } catch (error) {
      if (error instanceof EmptyMessageError) {
        return NextResponse.json({ error: 'Message must not be empty' }, { status: 400 })
      }
      // A closed ticket is terminal: fall through to the backend forward,
      // same as a skipped (not open) ticket.
      if (error instanceof TicketClosedError) {
        gateResponse = null
      } else {
        return safeError('Upstream unavailable. Please try again later.', 502)
      }
    }
  }

  if (gateResponse) return gateResponse

  const sessionToken = getSessionTokenFromRequest(request)
  if (!sessionToken) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const forwardBody: Record<string, unknown> = { message: body.message }
  if (typeof body.session_id === 'string') forwardBody.session_id = body.session_id
  if (typeof body.conversation_id === 'string') forwardBody.conversation_id = body.conversation_id

  const headers = buildProxyHeaders(ip, {
    'X-Session-Token': sessionToken,
  })

  let res: Response
  try {
    res = await forwardToBackend(SUPPORT_CORE_PATHS.chat, forwardBody, headers)
  } catch {
    return safeError('Upstream unavailable. Please try again later.', 502)
  }

  // Clone the response to parse JSON without consuming the original.
  const resClone = res.clone()
  let backendJson: Record<string, unknown> = {}
  try {
    const contentType = resClone.headers.get('content-type') || ''
    if (contentType.includes('application/json')) {
      backendJson = (await resClone.json()) as Record<string, unknown>
    }
  } catch {
    // Ignore parse errors; we'll just relay the original response.
  }

  // Handle ESCALATE action: create a site ticket server-side.
  // Guest identity: creates a guest ticket with cookie.
  // User identity: creates a user ticket (no cookie), with a daily cap of 5.
  if (res.ok && backendJson.action === 'ESCALATE') {
    const traceId = typeof backendJson.traceId === 'string' ? backendJson.traceId : 'unknown'
    const tag = typeof backendJson.escalationTag === 'string' ? backendJson.escalationTag : 'unknown'
    const sanitizedTag = sanitizeTagOrTraceId(tag)
    const sanitizedTraceId = sanitizeTagOrTraceId(traceId)

    const escalationSubject = `Chloe escalation: ${sanitizedTag}`
    const escalationReason = `chloe:${sanitizedTag}`
    const escalationMessage = `[Automated] Chloe escalated this chat for human help (reason: ${sanitizedTag}). Trace: ${sanitizedTraceId}.`

    // Guest identity: existing guest ticket creation with cookie.
    if (identity.kind === 'guest') {
      // Determine the guest token for the new ticket.
      // Reuse the cookie token only if it has no existing ticket; otherwise mint a fresh one.
      let ticketGuestToken: string
      let shouldSetCookie = false
      if (guestToken) {
        const tokenHasTicket = await hasAnyTicketForToken(guestToken)
        if (tokenHasTicket) {
          ticketGuestToken = randomBytes(32).toString('hex')
          shouldSetCookie = true
        } else {
          ticketGuestToken = guestToken
        }
      } else {
        ticketGuestToken = randomBytes(32).toString('hex')
        shouldSetCookie = true
      }

      // Apply per-IP daily cap (same as handoff). Null IP is never capped.
      let capHit = false
      if (ip) {
        const ipCap = checkRateLimit(`${ip}:handoff:ip-daily`, {
          windowMs: 24 * 60 * 60 * 1000,
          maxRequests: MAX_HANDOFFS_PER_IP_PER_DAY,
        })
        if (!ipCap.success) {
          capHit = true
          console.log(`TICKET_CAP traceId=${sanitizedTraceId}`)
        }
      }

      let ticketCreated = false
      let createdTicketId: string | null = null
      if (!capHit) {
        try {
          const prisma = getPrisma()
          const result = await createGuestTicket(prisma, {
            guestToken: ticketGuestToken,
            subject: escalationSubject,
            message: escalationMessage,
            type: 'GENERAL',
            escalationReason,
          })
          createdTicketId = result.ticket.id
          ticketCreated = true

          try {
            await notifyAdminsNewGuestTicket(prisma, {
              ticketId: result.ticket.id,
              subject: escalationSubject,
              kind: 'escalation',
              escalationTag: sanitizedTag,
            })
          } catch (notifyError) {
            console.error(`ESCALATE_NOTIFY_FAILED traceId=${sanitizedTraceId} ticketId=${result.ticket.id}`, notifyError)
          }
        } catch (error) {
          console.error(`ESCALATE_TICKET_CREATE_FAILED traceId=${sanitizedTraceId}`, error)
        }
      }

      // Only set cookie if ticket was actually created successfully.
      const finalShouldSetCookie = shouldSetCookie && ticketCreated

      // Relay the original backend response, attaching the cookie if needed.
      return relayBackendResponse(res, {
        setCookie: finalShouldSetCookie
          ? (response: NextResponse) => {
              response.cookies.set('support_guest_token', ticketGuestToken, {
                httpOnly: true,
                secure: process.env.NODE_ENV === 'production',
                sameSite: 'lax',
                maxAge: 60 * 60 * 24 * 365,
                path: '/',
              })
            }
          : undefined,
      })
    }

    // User identity: create a user ticket (no cookie) with a per-user daily cap of 5.
    if (identity.kind === 'user') {
      const userKey = supportIdentityKey(identity)
      let capHit = false
      if (userKey) {
        const userCap = checkRateLimit(`${userKey}:chloe-escalation-daily`, USER_ESCALATION_DAILY_CONFIG)
        if (!userCap.success) {
          capHit = true
          console.log(`TICKET_CAP traceId=${sanitizedTraceId}`)
        }
      }

      if (!capHit && userKey) {
        try {
          const prisma = getPrisma()
          const result = await createUserTicket(prisma, {
            userId: identity.userId,
            subject: escalationSubject,
            message: escalationMessage,
            type: 'GENERAL',
            escalationReason,
          })

          if (result.created && result.ticketId) {
            try {
              await notifyAdminsNewGuestTicket(prisma, {
                ticketId: result.ticketId,
                subject: escalationSubject,
                kind: 'escalation',
                escalationTag: sanitizedTag,
              })
            } catch (notifyError) {
              console.error(`ESCALATE_NOTIFY_FAILED traceId=${sanitizedTraceId} ticketId=${result.ticketId}`, notifyError)
            }
          }
        } catch (error) {
          console.error(`ESCALATE_TICKET_CREATE_FAILED traceId=${sanitizedTraceId}`, error)
        }
      }

      // No cookie for users. Relay the original backend response unchanged.
      return relayBackendResponse(res)
    }
  }

  return relayBackendResponse(res)
}