import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { createHash } from 'crypto'

const GUEST_TOKEN_HEX_LENGTH = 64
const GUEST_KEY_PREFIX = 'guest:'
const IP_KEY_PREFIX = 'ip:'

export function isValidGuestTokenFormat(token: string): boolean {
  if (typeof token !== 'string') return false
  if (token.length !== GUEST_TOKEN_HEX_LENGTH) return false
  return /^[0-9a-f]{64}$/.test(token)
}

export function sha256HexFirst16(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 16)
}

export function buildGuestKey(route: string, token: string): string {
  return `${GUEST_KEY_PREFIX}${route}:${sha256HexFirst16(token)}`
}

function buildIpKey(ip: string, route: string): string {
  return `${IP_KEY_PREFIX}${ip}:${route}`
}

export interface GuestRateLimitConfig {
  guest: { windowMs: number; maxRequests: number }
  ip?: { windowMs: number; maxRequests: number }
}

export function guestRateLimit(
  ip: string | null,
  guestToken: string | null,
  route: string,
  limits: GuestRateLimitConfig,
): { success: true } | { success: false; response: NextResponse } {
  if (guestToken && isValidGuestTokenFormat(guestToken)) {
    const guestKey = buildGuestKey(route, guestToken)
    const guestResult = checkRateLimit(guestKey, limits.guest)
    if (!guestResult.success) {
      return rateLimitResponse(guestResult as { success: false; resetTime: number; limit: number })
    }
  }

  if (ip && limits.ip) {
    const ipKey = buildIpKey(ip, route)
    const ipResult = checkRateLimit(ipKey, limits.ip)
    if (!ipResult.success) {
      return rateLimitResponse(ipResult as { success: false; resetTime: number; limit: number })
    }
  }

  return { success: true }
}

function rateLimitResponse(
  result: { success: false; resetTime: number; limit: number },
): { success: false; response: NextResponse } {
  const retryAfter = Math.ceil((result.resetTime - Date.now()) / 1000)
  const response = NextResponse.json(
    { error: 'Too many requests' },
    { status: 429 },
  )
  response.headers.set('Retry-After', String(retryAfter))
  return { success: false, response }
}