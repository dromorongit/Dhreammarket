import { NextRequest, NextResponse } from 'next/server'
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

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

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
  const rateLimit = supportCoreRateLimit(ip, 'feedback')
  if (rateLimit.success !== true) return rateLimit.response

  const bodyResult = await readJsonBody(request)
  if (!bodyResult.ok) return bodyResult.response
  const body = bodyResult.body as Record<string, unknown>

  if (typeof body.message_id !== 'string' || body.message_id.length === 0) {
    return NextResponse.json({ error: 'message_id is required' }, { status: 400 })
  }
  if (typeof body.helpful !== 'boolean') {
    return NextResponse.json({ error: 'helpful must be a boolean' }, { status: 400 })
  }
  if (body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 500)) {
    return NextResponse.json({ error: 'reason must be a string of 500 characters or fewer' }, { status: 400 })
  }

  const sessionToken = getSessionTokenFromRequest(request)
  if (!sessionToken) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const forwardBody: Record<string, unknown> = { message_id: body.message_id, helpful: body.helpful }
  if (typeof body.reason === 'string') forwardBody.reason = body.reason

  const headers = buildProxyHeaders(ip, {
    'X-Session-Token': sessionToken,
  })

  let res: Response
  try {
    res = await forwardToBackend(SUPPORT_CORE_PATHS.feedback, forwardBody, headers)
  } catch {
    return safeError('Upstream unavailable. Please try again later.', 502)
  }

  return relayBackendResponse(res)
}
