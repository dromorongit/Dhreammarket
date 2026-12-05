import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { createHash, timingSafeEqual } from 'crypto'
import { SignJWT, jwtVerify } from 'jose'

export const SUPPORT_CORE_SESSION_COOKIE = 'support_core_session'
export const SUPPORT_CORE_PREVIEW_COOKIE = 'support_core_preview'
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

// Preview key attempts are rate limited strictly so the preview key cannot be
// brute-forced through the website.
export const SUPPORT_CORE_PREVIEW_KEY_RATE_LIMIT = { windowMs: 15 * 60 * 1000, maxRequests: 5 }

// Preview cookie lives for one week.
export const SUPPORT_CORE_PREVIEW_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 7

export type SupportCoreMode = 'off' | 'preview' | 'on'

// Server-only env, never shipped to the browser.
function env(key: string): string | undefined {
  return process.env[key]
}

// SUPPORT_CORE_MODE replaces SUPPORT_CORE_ENABLED: off | preview | on,
// default off; missing or invalid means off.
export function supportCoreMode(): SupportCoreMode {
  const value = env('SUPPORT_CORE_MODE')
  if (value === 'preview' || value === 'on') return value
  return 'off'
}

export function isSupportCoreEnabled(): boolean {
  return supportCoreMode() === 'on'
}

export function isSupportCorePreview(): boolean {
  return supportCoreMode() === 'preview'
}

export function getSupportCorePreviewCookie(request: NextRequest): string | null {
  return request.cookies.get(SUPPORT_CORE_PREVIEW_COOKIE)?.value ?? null
}

function previewSigningSecret(): Uint8Array | null {
  const secret = env('SUPPORT_CORE_PREVIEW_SECRET')
  if (!secret || secret.length === 0) return null
  return new TextEncoder().encode(secret)
}

// Sign a preview cookie token (signature + expiry). Throws when the signing
// secret is not configured.
export async function signSupportCorePreviewToken(): Promise<string> {
  const secret = previewSigningSecret()
  if (!secret) throw new Error('SUPPORT_CORE_PREVIEW_SECRET is not configured')
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime(`${SUPPORT_CORE_PREVIEW_COOKIE_MAX_AGE_SECONDS}s`)
    .sign(secret)
}

// Verify a preview cookie token: valid signature and not expired. Fail closed.
export async function verifySupportCorePreviewCookie(token: string): Promise<boolean> {
  const secret = previewSigningSecret()
  if (!secret) return false
  try {
    await jwtVerify(token, secret)
    return true
  } catch {
    return false
  }
}

export function setSupportCorePreviewCookie(response: NextResponse, token: string): void {
  response.cookies.set({
    name: SUPPORT_CORE_PREVIEW_COOKIE,
    value: token,
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SUPPORT_CORE_PREVIEW_COOKIE_MAX_AGE_SECONDS,
  })
}

export function clearSupportCorePreviewCookie(response: NextResponse): void {
  response.cookies.set({
    name: SUPPORT_CORE_PREVIEW_COOKIE,
    value: '',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  })
}

// Access decision for Chloe and every support-core route:
// on: always accessible. preview: only with a valid, unexpired cookie. off: never.
export async function isSupportCoreAccessAllowed(request: NextRequest): Promise<boolean> {
  const mode = supportCoreMode()
  if (mode === 'on') return true
  if (mode === 'preview') {
    const token = getSupportCorePreviewCookie(request)
    return token !== null && (await verifySupportCorePreviewCookie(token))
  }
  return false
}

export function supportCorePreviewKeyRateLimit(
  ip: string | null,
): { success: true } | { success: false; response: NextResponse } {
  const key = `${ip ?? 'unknown'}:support-core:preview-key`
  const result = checkRateLimit(key, SUPPORT_CORE_PREVIEW_KEY_RATE_LIMIT)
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

export function supportCorePreviewKeyHash(key: string): Buffer {
  return createHash('sha256').update(key).digest()
}

function expectedSupportCorePreviewKeyHash(): Buffer | null {
  const hex = env('SUPPORT_CORE_PREVIEW_KEY_HASH')
  if (!hex || hex.length !== 64) return null
  const buf = Buffer.from(hex, 'hex')
  return buf.length === 32 ? buf : null
}

// Constant-time comparison of the SHA-256 of the submitted preview key against
// SUPPORT_CORE_PREVIEW_KEY_HASH. Never logs or echoes the key.
export function isSupportCorePreviewKeyValid(key: unknown): boolean {
  if (typeof key !== 'string' || key.length === 0) return false
  const expected = expectedSupportCorePreviewKeyHash()
  if (!expected) return false
  return timingSafeEqual(supportCorePreviewKeyHash(key), expected)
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

// Client IP sent to the backend comes only from x-real-ip when
// SUPPORT_CORE_TRUST_X_REAL_IP=true. cf-connecting-ip and x-forwarded-for are
// never trusted as client IP sources: both can be spoofed. When no usable
// source is present, return null: send no IP to the backend and report it
// server-side.
export function getGuaranteedClientIp(headers: Headers): string | null {
  if (isTrustXRealIpEnabled()) {
    const real = headers.get('x-real-ip')
    if (real && isSingleIp(real)) return real.trim()
  }
  return null
}

// Allowed origins for same-origin checks on support-core and support-preview
// routes. Comma-separated list of origins (scheme + host + port) read from
// SUPPORT_CORE_ALLOWED_ORIGIN. Behind Railway's proxy, request.url resolves to
// an internal hostname, so Origin must be compared against this explicit
// server-side allowlist, not against request.url.origin. Host and
// X-Forwarded-Host are never trusted as they are client-controlled.
export function allowedOrigins(): string[] {
  const value = env('SUPPORT_CORE_ALLOWED_ORIGIN')
  if (!value || value.length === 0) return []
  return value.split(',').map((o) => o.trim()).filter(Boolean)
}

// Same-origin guard:
// - GET: if Origin is present it must be in the allowlist; if absent, require
//   Sec-Fetch-Site: same-origin.
// - POST and other methods: an allowlisted Origin is required. Missing origin
//   is rejected (fail closed). Host and X-Forwarded-Host are never trusted.
export function isSameOrigin(request: NextRequest): boolean {
  const method = request.method
  const origin = request.headers.get('origin')
  const allowed = allowedOrigins()
  if (allowed.length === 0) return false

  if (method === 'GET') {
    if (origin) return allowed.includes(origin)
    // No Origin: accept only same-site navigation requests.
    return request.headers.get('sec-fetch-site') === 'same-origin'
  }

  // POST and other methods require an allowlisted Origin.
  if (!origin) return false
  return allowed.includes(origin)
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
