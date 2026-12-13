import crypto from 'crypto'

const MAX_FAILURES = 10
const WINDOW_MS = 15 * 60 * 1000
const MAX_STORE_SIZE = 10000

type FailureRecord = { count: number; resetTime: number }

// In-memory per-email login failure store.
// Keys are sha256(lowercased trimmed email) first 16 hex chars - never the raw email.
const store = new Map<string, FailureRecord>()

function hashKey(email: string): string {
  return crypto
    .createHash('sha256')
    .update(email.trim().toLowerCase())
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

export function isLoginBlocked(email: string): { blocked: true; retryAfter: number } | { blocked: false } {
  cleanupExpired()
  const key = hashKey(email)
  const record = store.get(key)
  if (!record) return { blocked: false }
  const now = Date.now()
  if (now > record.resetTime) {
    store.delete(key)
    return { blocked: false }
  }
  if (record.count >= MAX_FAILURES) {
    return { blocked: true, retryAfter: Math.ceil((record.resetTime - now) / 1000) }
  }
  return { blocked: false }
}

export function recordLoginFailure(email: string): { count: number; resetTime: number } {
  cleanupExpired()
  const key = hashKey(email)
  const now = Date.now()
  const record = store.get(key)
  if (!record || now > record.resetTime) {
    store.set(key, { count: 1, resetTime: now + WINDOW_MS })
    return { count: 1, resetTime: now + WINDOW_MS }
  }
  record.count++
  return { count: record.count, resetTime: record.resetTime }
}

export function clearLoginFailures(email: string): void {
  store.delete(hashKey(email))
}

export function getLoginFailureCount(email: string): number {
  cleanupExpired()
  const record = store.get(hashKey(email))
  return record ? record.count : 0
}

// Exposed for test introspection only. Production code must not import this.
export const loginThrottleStore: Map<string, FailureRecord> = store
