import crypto from 'crypto'

const MAX_SENDS_BY_PURPOSE: Record<'reset' | 'verify', number> = {
  reset: 3,
  verify: 5,
}
const WINDOW_MS = 60 * 60 * 1000
const MAX_STORE_SIZE = 10000

type SendRecord = { count: number; resetTime: number }

// In-memory per-address auth-email send store.
// Keys are sha256(purpose + lowercased trimmed email) first 16 hex chars - never the raw email.
const store = new Map<string, SendRecord>()

function hashKey(purpose: string, email: string): string {
  return crypto
    .createHash('sha256')
    .update(purpose + email.trim().toLowerCase())
    .digest('hex')
    .slice(0, 16)
}

function cleanupExpired(): void {
  const now = Date.now()
  for (const [key, record] of store.entries()) {
    if (now > record.resetTime) {
      store.delete(key)
    }
  }
  if (store.size > MAX_STORE_SIZE) {
    const excess = store.size - MAX_STORE_SIZE
    const keys = Array.from(store.keys())
    for (let i = 0; i < excess && i < keys.length; i++) {
      store.delete(keys[i])
    }
  }
}

export function shouldSendAuthEmail(purpose: 'reset' | 'verify', email: string): {
  allowed: boolean
  retryAfterSeconds: number
} {
  cleanupExpired()
  const key = hashKey(purpose, email)
  const record = store.get(key)
  const now = Date.now()
  if (!record || now > record.resetTime) {
    store.set(key, { count: 1, resetTime: now + WINDOW_MS })
    return { allowed: true, retryAfterSeconds: 0 }
  }
  const limit = MAX_SENDS_BY_PURPOSE[purpose]
  if (record.count >= limit) {
    return { allowed: false, retryAfterSeconds: Math.ceil((record.resetTime - now) / 1000) }
  }
  record.count++
  return { allowed: true, retryAfterSeconds: 0 }
}

// Exposed for test introspection only. Production code must not import this.
export const emailThrottleStore: Map<string, SendRecord> = store
