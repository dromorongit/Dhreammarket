const SESSION_ROUTE = '/api/support-core/session'
const CHAT_ROUTE = '/api/support-core/chat'
const THREAD_ROUTE = '/api/support-core/thread'
const TYPING_ROUTE = '/api/support-core/typing'
const FEEDBACK_ROUTE = '/api/support-core/feedback'
const HANDOFF_ROUTE = '/api/support-core/handoff'

interface ChloeContacts {
  email: string
  phones: string[]
  whatsapp: string
}

export type { ChloeContacts }

interface HandoffResult {
  ok: boolean
  ticketRef?: string
  contacts?: ChloeContacts
}

function postJson(route: string, body: unknown): Promise<Response> {
  return fetch(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'include',
    cache: 'no-store',
  })
}

export async function createChloeSession(): Promise<void> {
  const res = await postJson(SESSION_ROUTE, {})
  if (!res.ok) throw new Error(`session ${res.status}`)
}

export async function sendChloeMessage(message: string): Promise<{ ok: boolean; content: string; sessionExpired: boolean; escalated: boolean }> {
  const res = await postJson(CHAT_ROUTE, { message })
  if (res.status === 401) return { ok: false, content: '', sessionExpired: true, escalated: false }
  if (!res.ok) return { ok: false, content: '', sessionExpired: false, escalated: false }
  const data = (await res.json().catch(() => ({}))) as { message?: unknown; action?: unknown }
  const content =
    typeof data.message === 'string' && data.message.length > 0
      ? data.message
      : "I'm sorry, I had trouble with that. Please try again."
  return { ok: true, content, sessionExpired: false, escalated: data.action === 'ESCALATE' }
}

export interface ThreadMessage {
  text: string
  sender: 'visitor' | 'support'
  time: string
  senderLabel?: string
}

export interface ThreadResult {
  conversation: { status: string } | null
  messages: ThreadMessage[]
}

export type ReplyCode = 'limit' | 'closed' | 'error'

export interface SendThreadReplyResult {
  ok: boolean
  code?: ReplyCode
  text?: string
  time?: string
  status?: string
  reopened?: boolean
}

export interface TypingStatus {
  typing: boolean
  name?: string
}

export async function fetchChloeTyping(): Promise<TypingStatus> {
  try {
    const res = await fetch(TYPING_ROUTE, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      cache: 'no-store',
    })
    if (!res.ok) return { typing: false }
    const data = (await res.json().catch(() => ({}))) as {
      typing?: unknown
      name?: unknown
    }
    return {
      typing: Boolean(data.typing),
      name: typeof data.name === 'string' ? data.name : undefined,
    }
  } catch {
    return { typing: false }
  }
}

export async function fetchChloeThread(): Promise<ThreadResult> {
  try {
    const res = await fetch(THREAD_ROUTE, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      cache: 'no-store',
    })
    if (!res.ok) return { conversation: null, messages: [] }
    const data = (await res.json().catch(() => ({}))) as {
      conversation?: unknown
      messages?: unknown
    }
    return {
      conversation:
        data.conversation && typeof data.conversation === 'object' && !Array.isArray(data.conversation)
          ? (data.conversation as { status: string })
          : null,
      messages: Array.isArray(data.messages) ? (data.messages as ThreadMessage[]) : [],
    }
  } catch {
    return { conversation: null, messages: [] }
  }
}

export async function loadEscalationThread(): Promise<{ status: string; messages: ThreadMessage[] } | null> {
  try {
    const data = await fetchChloeThread()
    if (!data.conversation) return null
    if (data.conversation.status !== 'OPEN' && data.conversation.status !== 'IN_PROGRESS') return null
    return { status: data.conversation.status, messages: data.messages }
  } catch {
    return null
  }
}

export async function sendChloeThreadReply(message: string): Promise<SendThreadReplyResult> {
  try {
    const res = await fetch(THREAD_ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
      credentials: 'include',
      cache: 'no-store',
    })
    if (res.status === 429) return { ok: false, code: 'limit' }
    if (res.status === 409) return { ok: false, code: 'closed' }
    if (!res.ok) return { ok: false, code: 'error' }
    const data = (await res.json().catch(() => ({}))) as {
      text?: unknown
      time?: unknown
      status?: unknown
      reopened?: unknown
    }
    return {
      ok: true,
      text: typeof data.text === 'string' ? data.text : undefined,
      time: typeof data.time === 'string' ? data.time : undefined,
      status: typeof data.status === 'string' ? data.status : undefined,
      reopened: Boolean(data.reopened),
    }
  } catch {
    return { ok: false, code: 'error' }
  }
}

export async function sendChloeFeedback(messageId: string, helpful: boolean): Promise<void> {
  try {
    await postJson(FEEDBACK_ROUTE, { message_id: messageId, helpful })
  } catch {
  }
}

export async function requestChloeHandoff(subject: string, message: string): Promise<HandoffResult> {
  const res = await postJson(HANDOFF_ROUTE, { subject, message, website: '' })
  if (!res.ok) return { ok: false }
  const data = (await res.json().catch(() => ({}))) as {
    ticketRef?: unknown
    contacts?: unknown
  }
  return {
    ok: true,
    ticketRef: typeof data.ticketRef === 'string' ? data.ticketRef : undefined,
    contacts: data.contacts as ChloeContacts | undefined,
  }
}
