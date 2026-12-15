import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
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
  SUPPORT_CORE_PATHS,
  safeError,
} from '@/lib/support-core/proxy'
import { resolveSupportIdentity } from '@/lib/support-core/identity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Per-request identifier forwarded to the backend and written into failure logs
// so a failed call can be traced without logging secrets, tokens or full URLs.
const REQUEST_ID_HEADER = 'x-request-id'

function logSessionError(requestId: string, stage: string, error: unknown): void {
  const name = error instanceof Error ? error.name : 'Error'
  const message = error instanceof Error ? error.message : String(error)
  // Never log secrets, tokens or full URLs: only the error name, message,
  // stage and request identifier.
  console.error(`[support-core/session] request ${requestId} ${stage} failed: ${name}: ${message}`)
}

export async function POST(request: NextRequest) {
  const requestId = request.headers.get(REQUEST_ID_HEADER) ?? randomUUID()

  if (!(await isSupportCoreAccessAllowed(request))) return supportCoreNotFound()

  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const identity = await resolveSupportIdentity(request)
  if (identity.kind === 'denied') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const ip = getGuaranteedClientIp(request.headers)
  const rateLimit = supportCoreRateLimit(ip, 'session')
  if (rateLimit.success !== true) return rateLimit.response

  const bodyResult = await readJsonBody(request)
  if (!bodyResult.ok) return bodyResult.response
  const body = bodyResult.body as Record<string, unknown>

  // The backend session stays anonymous for both guest and logged-in users:
  // never forward any user id, role, or a client-supplied user_ref.
  const forwardBody: Record<string, unknown> = {}

  const headers = buildProxyHeaders(ip, {
    'X-S2S-Secret': process.env.SUPPORT_CORE_S2S_SECRET ?? '',
    [REQUEST_ID_HEADER]: requestId,
  })

  // Forward to the backend. Failures here (missing config, network, timeout)
  // are reported as 503 (misconfiguration) or 502 (upstream), never 500.
  let res: Response
  try {
    res = await forwardToBackend(SUPPORT_CORE_PATHS.session, forwardBody, headers)
  } catch (error) {
    logSessionError(requestId, 'upstream', error)
    const configured =
      process.env.SUPPORT_CORE_BASE_URL !== undefined && process.env.SUPPORT_CORE_BASE_URL !== ''
    return safeError(
      configured
        ? 'Upstream unavailable. Please try again later.'
        : 'Support backend is not configured. Please try again later.',
      configured ? 502 : 503,
    )
  }

  // Never surface a backend 5xx as a website 500; report upstream failures as 502.
  if (res.status >= 500) {
    logSessionError(requestId, 'upstream', new Error(`backend HTTP ${res.status}`))
    return safeError('Upstream unavailable. Please try again later.', 502)
  }

  // Relay the backend response (including the HttpOnly session cookie). Any
  // relay failure is reported as 502, never 500.
  let response: NextResponse
  try {
    response = await relayBackendResponse(res, { captureSessionToken: true })
  } catch (error) {
    logSessionError(requestId, 'relay', error)
    return safeError('Upstream unavailable. Please try again later.', 502)
  }

  return response
}
