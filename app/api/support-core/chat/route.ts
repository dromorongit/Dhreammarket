import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'crypto'
import {
  isSupportCoreAccessAllowed,
  supportCoreNotFound,
  isSameOrigin,
  isLoggedIn,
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
import { findOpenGuestTicket, appendGuestMessage, EmptyMessageError, TicketClosedError } from '@/lib/support-core/guest-message'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const FIRST_FOLLOWUP_TEXT = "I've added this to your request for our team."
const ALREADY_WITH_TEAM_TEXT = 'This is already with our team. You can reach us at support@dhreamarket.com or on WhatsApp +44 7869 840464, Mon–Fri 9–6 GMT.'

function generateTraceId(): string {
  return createHash('sha256').update(`${Date.now()}-${Math.random()}`).digest('hex').slice(0, 32)
}

function guestCookie(request: NextRequest): string | null {
  return request.cookies.get('support_guest_token')?.value || null
}

export async function POST(request: NextRequest) {
  if (!(await isSupportCoreAccessAllowed(request))) return supportCoreNotFound()

  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (isLoggedIn(request)) {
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
  if (guestToken) {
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
            replyText = FIRST_FOLLOWUP_TEXT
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

  return relayBackendResponse(res)
}
