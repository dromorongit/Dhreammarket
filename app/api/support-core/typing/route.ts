import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import {
  isSupportCoreAccessAllowed,
  supportCoreNotFound,
  isSameOrigin,
  getGuaranteedClientIp,
} from '@/lib/support-core/proxy'
import { resolveSupportIdentity, supportIdentityKey } from '@/lib/support-core/identity'
import { checkRateLimit } from '@/lib/rate-limit'
import { getTyping } from '@/lib/support-core/typing'
import { guestRateLimit, isValidGuestTokenFormat } from '@/lib/support-core/guest-rate-limit'
import { findOpenUserConversation } from '@/lib/support-core/user-ticket'

export const dynamic = 'force-dynamic'

function guestCookie(request: NextRequest): string | null {
  return request.cookies.get('support_guest_token')?.value || null
}

async function findGuestConversation(prisma: ReturnType<typeof getPrisma>, guestToken: string) {
  return prisma.supportConversation.findFirst({
    where: { customerType: 'GUEST', guestToken },
    include: { ticket: { select: { id: true, status: true } } },
    orderBy: { lastMessageAt: 'desc' },
  })
}

// GET /api/support-core/typing — visitor-side typing status for the guest's
// own conversation. Identified only from the HttpOnly support_guest_token
// cookie; the conversation id is resolved server-side so a guest can never
// read another guest's typing status. Returns only { typing, name? }.
export async function GET(request: NextRequest) {
  if (!(await isSupportCoreAccessAllowed(request))) return supportCoreNotFound()

  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const identity = await resolveSupportIdentity(request)
  if (identity.kind === 'denied') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  if (identity.kind === 'user') {
    const userKey = supportIdentityKey(identity)
    if (userKey) {
      const userRateLimit = checkRateLimit(`${userKey}:typing-get`, { windowMs: 60 * 1000, maxRequests: 120 })
      if (!userRateLimit.success) {
        const retryAfter = Math.ceil((userRateLimit.resetTime! - Date.now()) / 1000)
        return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': String(retryAfter) } })
      }
    }

    const prisma = getPrisma()
    const conversation = await findOpenUserConversation(prisma, identity.userId)
    if (!conversation) {
      return NextResponse.json({ typing: false })
    }

    return NextResponse.json(getTyping(conversation.ticketId))
  }

  const guestToken = guestCookie(request)
  if (!guestToken) {
    return NextResponse.json({ typing: false })
  }

  if (!isValidGuestTokenFormat(guestToken)) {
    return NextResponse.json({ typing: false })
  }

   const ip = getGuaranteedClientIp(request.headers)
   const rateLimit = guestRateLimit(ip, guestToken, 'typing-get', {
     guest: { windowMs: 60 * 1000, maxRequests: 120 },
     ip: { windowMs: 60 * 1000, maxRequests: 600 },
   })
  if (rateLimit.success !== true) return rateLimit.response

  const prisma = getPrisma()
  const conversation = await findGuestConversation(prisma, guestToken)
  if (!conversation) {
    return NextResponse.json({ typing: false })
  }

  return NextResponse.json(getTyping(conversation.ticket.id))
}
