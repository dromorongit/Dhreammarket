import { NextRequest, NextResponse } from 'next/server'
import {
  getGuaranteedClientIp,
  isSupportCorePreview,
  isSupportCorePreviewKeyValid,
  readJsonBody,
  signSupportCorePreviewToken,
  setSupportCorePreviewCookie,
  supportCoreNotFound,
  supportCorePreviewKeyRateLimit,
} from '@/lib/support-core/proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST /api/support-preview/key — submit the preview key by POST. Compares its
// SHA-256 in constant time against SUPPORT_CORE_PREVIEW_KEY_HASH and, on a
// match, sets an expiring, signed, HttpOnly, Secure preview cookie. The key is
// never placed in a URL or logged. Rate limited per IP.
export async function POST(request: NextRequest) {
  if (!isSupportCorePreview()) return supportCoreNotFound()

  const ip = getGuaranteedClientIp(request.headers)
  const rateLimit = supportCorePreviewKeyRateLimit(ip)
  if (rateLimit.success !== true) return rateLimit.response

  const bodyResult = await readJsonBody(request)
  if (!bodyResult.ok) return bodyResult.response
  const key = (bodyResult.body as { key?: unknown }).key

  if (!isSupportCorePreviewKeyValid(key)) {
    return NextResponse.json({ error: 'Invalid preview key' }, { status: 401 })
  }

  let token: string
  try {
    token = await signSupportCorePreviewToken()
  } catch {
    return NextResponse.json({ error: 'Preview is not configured' }, { status: 500 })
  }

  // Redirect to the homepage so Chloe and support-core routes are immediately
  // available with the new cookie. The key is never included in the URL.
  const response = NextResponse.redirect(new URL('/', request.url), 302)
  setSupportCorePreviewCookie(response, token)
  return response
}
