import { NextRequest } from 'next/server'
import { verifyToken } from '@/lib/auth-middleware'
import { isValidGuestTokenFormat, sha256HexFirst16 } from '@/lib/support-core/guest-rate-limit'

export const CHLOE_USER_ROLES = ['CUSTOMER', 'VENDOR', 'INFLUENCER'] as const

export type ChloeUserRole = (typeof CHLOE_USER_ROLES)[number]

export type SupportIdentity =
  | { kind: 'guest'; guestToken: string | null }
  | { kind: 'user'; userId: string; role: ChloeUserRole }
  | { kind: 'denied' }

const SESSION_COOKIE = 'token'
const GUEST_TOKEN_COOKIE = 'support_guest_token'

export function isLoggedInChloeEnabled(): boolean {
  return process.env.SUPPORT_CORE_LOGGED_IN === 'on'
}

function isChloeUserRole(role: string): role is ChloeUserRole {
  return (CHLOE_USER_ROLES as readonly string[]).includes(role)
}

export async function resolveSupportIdentity(request: NextRequest): Promise<SupportIdentity> {
  let authenticated = false
  let userId = ''
  let role = ''

  try {
    const sessionToken = request.cookies.get(SESSION_COOKIE)?.value ?? null
    if (sessionToken) {
      const outcome = await verifyToken(sessionToken)
      if (outcome.authenticated) {
        authenticated = true
        userId = outcome.userId
        role = outcome.role
      }
    }
  } catch {
    // Any verifier error means guest: never throw.
  }

  if (!authenticated) {
    const guestToken = request.cookies.get(GUEST_TOKEN_COOKIE)?.value ?? null
    return {
      kind: 'guest',
      guestToken: guestToken && isValidGuestTokenFormat(guestToken) ? guestToken : null,
    }
  }

  if (!isLoggedInChloeEnabled()) return { kind: 'denied' }
  if (!isChloeUserRole(role)) return { kind: 'denied' }
  return { kind: 'user', userId, role }
}

export function supportIdentityKey(identity: SupportIdentity): string | null {
  if (identity.kind === 'user') return `user:${identity.userId}`
  if (identity.kind === 'guest') {
    if (!identity.guestToken) return null
    return `guest:${sha256HexFirst16(identity.guestToken)}`
  }
  return null
}
