// Short-lived in-memory store of "admin is typing" pings per support
// conversation (keyed by ticket id). Each entry holds the timestamp at which
// it was recorded and the replying admin's first name. Entries expire after
// TYPING_TTL_MS (6s) so a stale ping never shows a persistent indicator.
//
// NOTE: this store is per-process-instance. In serverless deployments each
// function instance keeps its own map, so pings are not shared across
// instances, and the store resets on every deploy/cold start. No schema
// change is required.
const TYPING_TTL_MS = 6000

interface TypingEntry {
  name: string
  expiresAt: number
}

const typingStore = new Map<string, TypingEntry>()

function now(): number {
  return Date.now()
}

function deleteExpired(): void {
  const time = now()
  for (const [conversationId, entry] of typingStore.entries()) {
    if (time >= entry.expiresAt) {
      typingStore.delete(conversationId)
    }
  }
}

// Record that an admin is typing in a conversation. Re-recording refreshes the
// expiry. The draft text itself is never read or stored.
export function recordTyping(conversationId: string, name: string, ttlMs: number = TYPING_TTL_MS): void {
  typingStore.set(conversationId, { name, expiresAt: now() + ttlMs })
  deleteExpired()
}

// Return the current typing status for a conversation. Expired entries are
// dropped lazily on read.
export function getTyping(conversationId: string): { typing: boolean; name?: string } {
  const entry = typingStore.get(conversationId)
  if (!entry) return { typing: false }
  if (now() >= entry.expiresAt) {
    typingStore.delete(conversationId)
    return { typing: false }
  }
  return { typing: true, name: entry.name }
}

export function clearTyping(conversationId: string): void {
  typingStore.delete(conversationId)
}

export function typingStoreSizeForTest(): number {
  return typingStore.size
}

// Best-effort background cleanup so long-lived instances do not grow the map
// indefinitely. Disabled in test environments so tests control time directly.
if (typeof process !== 'undefined' && process.env.NODE_ENV !== 'test') {
  setInterval(() => {
    deleteExpired()
  }, 10 * 1000).unref()
}
