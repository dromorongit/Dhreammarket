import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { isSupportCoreAccessAllowed, supportCoreNotFound, isSameOrigin } from '@/lib/support-core/proxy'
import { checkRateLimit } from '@/lib/rate-limit'
import { recordTyping } from '@/lib/support-core/typing'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// About one ping per 2 seconds per admin per conversation.
const TYPING_RATE_LIMIT = { windowMs: 2 * 1000, maxRequests: 1 }
const TYPING_TTL_MS = 6 * 1000

// POST /api/admin/support/[id]/typing — records that an admin is typing a
// reply in the conversation. Admin-only, same-origin, rate limited. The ping
// carries a timestamp and the admin's first name only; draft text is never
// read or stored.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!(await isSupportCoreAccessAllowed(request))) return supportCoreNotFound()

  const adminUser = await requireAdmin()
  if (adminUser instanceof NextResponse) {
    return adminUser
  }

  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { id } = await params
  const rateLimit = checkRateLimit(`${adminUser.userId}:${id}:typing`, TYPING_RATE_LIMIT)
  if (!rateLimit.success) {
    return NextResponse.json(
      { error: 'Too many requests. Please try again later.' },
      { status: 429 },
    )
  }

  // The admin's first name comes from their profile; the draft text in the
  // request body is intentionally never read or stored.
  const admin = await getPrisma().user.findUnique({
    where: { id: adminUser.userId },
    select: { profile: { select: { firstName: true } } },
  })

  recordTyping(id, admin?.profile?.firstName ?? '', TYPING_TTL_MS)

  return NextResponse.json({ ok: true })
}
