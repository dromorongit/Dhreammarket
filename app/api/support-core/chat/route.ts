import { NextRequest, NextResponse } from 'next/server'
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

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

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
