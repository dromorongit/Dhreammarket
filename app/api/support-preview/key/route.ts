import { NextRequest, NextResponse } from 'next/server'
import {
  getGuaranteedClientIp,
  isSameOrigin,
  isSupportCorePreview,
  isSupportCorePreviewKeyValid,
  MAX_REQUEST_BODY_BYTES,
  readJsonBody,
  signSupportCorePreviewToken,
  setSupportCorePreviewCookie,
  supportCoreNotFound,
  supportCorePreviewKeyRateLimit,
  allowedOrigins,
} from '@/lib/support-core/proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST /api/support-preview/key — submit the preview key by POST (JSON or
// application/x-www-form-urlencoded from the page form). Compares its SHA-256
// in constant time against SUPPORT_CORE_PREVIEW_KEY_HASH and, on a match, sets
// an expiring, signed, HttpOnly, Secure preview cookie. The key is never
// placed in a URL or logged. Rate limited per IP. Same-origin enforced.
async function readPreviewKey(request: NextRequest): Promise<
  | { ok: true; key: string | null; form: boolean }
  | { ok: false; response: NextResponse }
> {
  const contentType = request.headers.get('content-type') ?? ''
  const isForm = contentType.includes('application/x-www-form-urlencoded')

  if (isForm) {
    const contentLength = request.headers.get('content-length')
    if (contentLength) {
      const len = Number(contentLength)
      if (!Number.isFinite(len) || len > MAX_REQUEST_BODY_BYTES || len < 0) {
        return {
          ok: false,
          response: NextResponse.json(
            { error: 'Request body too large' },
            { status: 413 },
          ),
        }
      }
    }
    const text = await request.text()
    const params = new URLSearchParams(text)
    return { ok: true, key: params.get('key'), form: true }
  }

  // JSON fallback keeps the existing size limit and validation from readJsonBody.
  const bodyResult = await readJsonBody(request)
  if (!bodyResult.ok) return { ok: false, response: bodyResult.response }
  const key = (bodyResult.body as { key?: unknown }).key
  return { ok: true, key: typeof key === 'string' ? key : null, form: false }
}

// Log a same-origin rejection on rejection only. Never logs cookies, body, or
// secrets. Marker support-core-origin-v2 lets ops filter these lines.
function logSupportCoreOriginRejection(request: NextRequest): void {
  const origin = request.headers.get('origin') ?? '(none)'
  const secFetchSite = request.headers.get('sec-fetch-site') ?? '(none)'
  console.error(
    JSON.stringify({
      marker: 'support-core-origin-v2',
      method: request.method,
      origin,
      'sec-fetch-site': secFetchSite,
      allowlist: allowedOrigins(),
    })
  )
}

export async function POST(request: NextRequest) {
  if (!isSupportCorePreview()) return supportCoreNotFound()

  const ip = getGuaranteedClientIp(request.headers)
  const rateLimit = supportCorePreviewKeyRateLimit(ip)
  if (rateLimit.success !== true) return rateLimit.response

  // Same-origin guard: reject cross-origin form posts.
  if (!isSameOrigin(request)) {
    logSupportCoreOriginRejection(request)
    return NextResponse.json({ error: 'Invalid request origin' }, { status: 403 })
  }

  const bodyResult = await readPreviewKey(request)
  if (!bodyResult.ok) return bodyResult.response
  const { key, form } = bodyResult

  if (!isSupportCorePreviewKeyValid(key)) {
    // Form submissions return to the page with a generic error, never echoing
    // the key. JSON callers get a 401.
    if (form) {
      const response = new NextResponse(null, {
        status: 303,
        headers: { Location: '/support-preview?error=1' },
      })
      return response
    }
    return NextResponse.json({ error: 'Invalid preview key' }, { status: 401 })
  }

  let token: string
  try {
    token = await signSupportCorePreviewToken()
  } catch {
    return NextResponse.json({ error: 'Preview is not configured' }, { status: 500 })
  }

  // Redirect to the homepage with a relative Location so a proxy's internal
  // hostname is never embedded in the response.
  const response = new NextResponse(null, { status: 303, headers: { Location: '/' } })
  setSupportCorePreviewCookie(response, token)
  return response
}
