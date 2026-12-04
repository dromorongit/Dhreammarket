import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'

export const SUPPORT_CORE_SESSION_COOKIE = 'support_core_session'
export const BACKEND_REQUEST_TIMEOUT_MS = 10000
export const MAX_REQUEST_BODY_BYTES = 4096

// Backend paths proxied by the website support core.
export const SUPPORT_CORE_PATHS = {
  session: '/ai-support/sessions',
  chat: '/ai-support/chat',
  feedback: '/ai-support/feedback',
  confirm: '/ai-support/confirm',
  handoff: '/ai-support/handoff',
} as const

// Server-only env, never shipped to the browser.
function env(key: string): string | undefined {
  return process.env[key]
}

export function isSupportCoreEnabled(): boolean {
  return env('SUPPORT_CORE_ENABLED') === 'true'
}

export function isTrustXRealIpEnabled(): boolean {
  return env('SUPPORT_CORE_TRUST_X_REAL_IP') === 'true'
}

function isSingleIp(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return false
  if (trimmed.includes(',')) return false
  if (/\s/.test(trimmed)) return false
  return /^[0-9a-fA-F:.]+$/.test(trimmed)
}

export function supportCoreNotFound(): NextResponse {
  return NextResponse.json({ error: 'Not found' }, { status: 404 })
}

// Client IP forwarded to the backend is taken from cf-connecting-ip, the
// header the hosting platform guarantees. x-forwarded-for is browser-supplied
// and is never used as a client IP source. x-real-ip is accepted only as a
// single validated IP when SUPPORT_CORE_TRUST_X_REAL_IP=true; otherwise it is
// ignored. When no usable source is present, return null: send no IP to the
// backend and report it server-side.
export function getGuaranteedClientIp(headers: Headers): string | null {
  const cf = headers.get('cf-connecting-ip')
  if (cf) {
    const trimmed = cf.trim()
    if (/^[0-9a-fA-F:.]+$/.test(trimmed) && trimmed.length > 0) return trimmed
    return null
  }
  if (isTrustXRealIpEnabled()) {
    const real = headers.get('x-real-ip')
    if (real && isSingleIp(real)) return real.trim()
  }
  return null
}

// Same-origin guard: when an Origin header is present it must match the
// request's own origin. Missing origin (non-browser callers) is allowed.
export function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin')
  if (!origin) return true
  try {
    return origin === new URL(request.url).origin
  } catch {
    return false
  }
}

export function supportCoreRateLimit(
  ip: string | null,
  route: string,
): { success: true } | { success: false; response: NextResponse } {
  const key = `${ip ?? 'unknown'}:support-core:${route}`
  const config = { windowMs: 60 * 1000, maxRequests: 30 }
  const result = checkRateLimit(key, config)
  if (!result.success) {
    return {
      success: false,
      response: NextResponse.json(
        { error: 'Too many requests. Please try again later.' },
        { status: 429 },
      ),
    }
  }
  return { success: true }
}

// Read and validate the JSON body. Enforces a hard byte cap so oversize
// payloads never reach the backend.
export async function readJsonBody(
  request: NextRequest,
): Promise<
  | { ok: true; body: unknown }
  | { ok: false; response: NextResponse }
> {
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

  let body: unknown
  try {
    body = (await request.json()) ?? {}
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Invalid JSON body' },
        { status: 400 },
      ),
    }
  }

  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }),
    }
  }

  return { ok: true, body }
}

// Headers forwarded to the backend. X-Proxy-Secret + X-Forwarded-For are sent
// together only when a guaranteed client IP is available; otherwise neither is
// sent and the absence is reported server-side by the caller.
export function buildProxyHeaders(
  ip: string | null,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = { ...extra }
  const proxySecret = env('SUPPORT_CORE_PROXY_SECRET')
  if (ip && proxySecret) {
    headers['X-Proxy-Secret'] = proxySecret
    headers['X-Forwarded-For'] = ip
  }
  return headers
}

// Forward a JSON request to the support backend with a hard timeout. Callers
// must catch timeouts/network failures and return a safe 502.
export async function forwardToBackend(
  path: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<Response> {
  const base = env('SUPPORT_CORE_BASE_URL')
  if (!base) {
    throw new Error('SUPPORT_CORE_BASE_URL is not configured')
  }
  const url = base.replace(/\/$/, '') + path
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), BACKEND_REQUEST_TIMEOUT_MS)
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
}

export function redactSecrets(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(redactSecrets)
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj)) {
      const lower = key.toLowerCase()
      if (
        lower === 'session_token' ||
        lower === 's2s_secret' ||
        lower === 'proxy_secret' ||
        lower === 'authorization' ||
        lower === 'x-s2s-secret' ||
        lower === 'x-proxy-secret'
      ) {
        continue
      }
      out[key] = redactSecrets(value)
    }
    return out
  }
  return obj
}

// Relay a backend response to the browser, stripping secret fields. When
// captureSessionToken is set and the backend issued one, it is stored in an
// HttpOnly, Secure cookie and never returned in the JSON body.
export async function relayBackendResponse(
  res: Response,
  options: { captureSessionToken?: boolean; setCookie?: (response: NextResponse) => void } = {},
): Promise<NextResponse> {
  let body: unknown = {}
  const contentType = res.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    try {
      body = await res.json()
    } catch {
      body = {}
    }
  }

  const safeBody = redactSecrets(body)
  const response = NextResponse.json(safeBody, { status: res.status })

  if (options.captureSessionToken && body && typeof body === 'object') {
    const token = (body as { session_token?: string }).session_token
    if (typeof token === 'string' && token.length > 0) {
      setSessionCookie(response, token)
    }
  }

  if (options.setCookie) {
    options.setCookie(response)
  }

  return response
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set({
    name: SUPPORT_CORE_SESSION_COOKIE,
    value: token,
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
  })
}

export function getSessionTokenFromRequest(request: NextRequest): string | null {
  return request.cookies.get(SUPPORT_CORE_SESSION_COOKIE)?.value ?? null
}

export function safeUpstreamError(): NextResponse {
  return NextResponse.json(
    { error: 'Upstream unavailable. Please try again later.' },
    { status: 502 },
  )
}

export function safeError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status })
}

// Reject visitors that already have a website login session. Support core is
// anonymous-only.
export function isLoggedIn(request: NextRequest): boolean {
  return Boolean(request.cookies.get('token')?.value)
}
