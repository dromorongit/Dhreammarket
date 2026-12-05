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
  const rateLimit = supportCoreRateLimit(ip, 'session')
  if (rateLimit.success !== true) return rateLimit.response

  const bodyResult = await readJsonBody(request)
  if (!bodyResult.ok) return bodyResult.response
  const body = bodyResult.body as Record<string, unknown>

  // Anonymous S2S session creation: never forward an invite_code. Only a
  // string user_ref is passed through; everything else is dropped.
  const forwardBody: Record<string, unknown> = {}
  if (typeof body.user_ref === 'string') forwardBody.user_ref = body.user_ref

  const headers = buildProxyHeaders(ip, {
    'X-S2S-Secret': process.env.SUPPORT_CORE_S2S_SECRET ?? '',
  })

  let res: Response
  try {
    res = await forwardToBackend(SUPPORT_CORE_PATHS.session, forwardBody, headers)
  } catch {
    return safeError('Upstream unavailable. Please try again later.', 502)
  }

  // The backend session token is stored in an HttpOnly, Secure cookie and is
  // never returned to the browser in the JSON body.
  return relayBackendResponse(res, { captureSessionToken: true })
}
