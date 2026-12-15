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
import { resolveSupportIdentity } from '@/lib/support-core/identity'
import { SUPPORT_CONTACTS } from '@/lib/support-core/contacts'
import { isWithinSupportHours, SUPPORT_HOURS_TEXT } from '@/lib/support-core/support-hours'
import { findOpenGuestTicket, appendGuestMessage, EmptyMessageError, TicketClosedError } from '@/lib/support-core/guest-message'
import { createGuestTicket, notifyAdminsNewGuestTicket } from '@/lib/support-core/guest-ticket-create'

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
  // Guest identity only: a logged-in user skips ticket creation entirely;
  // the owner will add the user escalation path here in a later task.
  if (identity.kind === 'guest' && res.ok && backendJson.action === 'ESCALATE') {
    const traceId = typeof backendJson.traceId === 'string' ? backendJson.traceId : 'unknown'
    const tag = typeof backendJson.escalationTag === 'string' ? backendJson.escalationTag : 'unknown'
    const sanitizedTag = sanitizeTagOrTraceId(tag)
    const sanitizedTraceId = sanitizeTagOrTraceId(traceId)

    const escalationSubject = `Chloe escalation: ${sanitizedTag}`
    const escalationReason = `chloe:${sanitizedTag}`
    const escalationMessage = `[Automated] Chloe escalated this chat for human help (reason: ${sanitizedTag}). Trace: ${sanitizedTraceId}.`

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

  return relayBackendResponse(res)
}