import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createChloeSession,
  fetchChloeThread,
  fetchChloeTyping,
  loadEscalationThread,
  sendChloeMessage,
  sendChloeThreadReply,
  sendChloeFeedback,
  requestChloeHandoff,
} from './chloe-api'

beforeEach(() => {
  globalThis.fetch = vi.fn()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function mockResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function lastFetch(): [string, RequestInit] {
  const calls = (globalThis.fetch as ReturnType<typeof vi.fn> & { mock: { calls: [string, RequestInit][] } }).mock.calls
  return calls[calls.length - 1]
}

describe('support-core api helpers', () => {
  it('createChloeSession posts an empty body with cookies', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ session_id: 's1' }, 201))
    await createChloeSession()
    const [url, init] = lastFetch()
    expect(url).toBe('/api/support-core/session')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(JSON.parse(init.body as string)).toEqual({})
  })

  it('sendChloeMessage returns the bot content', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ message: 'hi there' }))
    const result = await sendChloeMessage('hello')
    expect(result).toEqual({ ok: true, content: 'hi there', sessionExpired: false, escalated: false })
    const [url, init] = lastFetch()
    expect(url).toBe('/api/support-core/chat')
    expect(JSON.parse(init.body as string)).toEqual({ message: 'hello' })
  })

  it('sendChloeMessage returns escalated true only for ESCALATE', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      mockResponse({ message: 'Escalated', action: 'ESCALATE' }),
    )
    const result = await sendChloeMessage('help')
    expect(result.escalated).toBe(true)
    expect(result.content).toBe('Escalated')
  })

  it('sendChloeMessage returns escalated false for ANSWER', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      mockResponse({ message: 'Hello', action: 'ANSWER' }),
    )
    const result = await sendChloeMessage('help')
    expect(result.escalated).toBe(false)
    expect(result.content).toBe('Hello')
  })

  it('sendChloeMessage returns escalated false for CLARIFY', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      mockResponse({ message: 'Clarify', action: 'CLARIFY' }),
    )
    const result = await sendChloeMessage('help')
    expect(result.escalated).toBe(false)
  })

  it('sendChloeMessage returns escalated false for REFUSE', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      mockResponse({ message: 'Refused', action: 'REFUSE' }),
    )
    const result = await sendChloeMessage('help')
    expect(result.escalated).toBe(false)
  })

  it('sendChloeMessage treats 401 as expired session', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ error: 'Unauthorized' }, 401))
    const result = await sendChloeMessage('hello')
    expect(result).toEqual({ ok: false, content: '', sessionExpired: true, escalated: false })
  })

  it('sendChloeMessage treats other errors as unavailable', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ error: 'down' }, 502))
    const result = await sendChloeMessage('hello')
    expect(result).toEqual({ ok: false, content: '', sessionExpired: false, escalated: false })
  })

  it('sendChloeFeedback posts feedback and swallows errors', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ ok: true }))
    await sendChloeFeedback('msg-1', true)
    const [, init] = lastFetch()
    expect(JSON.parse(init.body as string)).toEqual({ message_id: 'msg-1', helpful: true })

    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'))
    await expect(sendChloeFeedback('msg-1', false)).resolves.toBeUndefined()
  })

  it('requestChloeHandoff includes the hidden honeypot field and returns contacts', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      mockResponse({ ticketRef: 'ticket-9', contacts: { email: 'a', phones: [], whatsapp: 'b' } }, 201),
    )
    const result = await requestChloeHandoff('Human support requested', 'help me')
    expect(result.ok).toBe(true)
    expect(result.ticketRef).toBe('ticket-9')
    const [url, init] = lastFetch()
    expect(url).toBe('/api/support-core/handoff')
    const body = JSON.parse(init.body as string)
    expect(body.subject).toBe('Human support requested')
    expect(body.message).toBe('help me')
    expect(body.website).toBe('')

    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ error: 'down' }, 502))
    const failed = await requestChloeHandoff('x', 'y')
    expect(failed).toEqual({ ok: false })
  })

  describe('thread', () => {
    it('fetchChloeThread returns the conversation and messages', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        mockResponse({
          conversation: { status: 'OPEN' },
          messages: [
            { text: 'hi', sender: 'visitor', time: '2026-12-05T00:00:00Z' },
            { text: 'hello', sender: 'support', time: '2026-12-05T00:01:00Z' },
          ],
        }),
      )
      const result = await fetchChloeThread()
      expect(result).toEqual({
        conversation: { status: 'OPEN' },
        messages: [
          { text: 'hi', sender: 'visitor', time: '2026-12-05T00:00:00Z' },
          { text: 'hello', sender: 'support', time: '2026-12-05T00:01:00Z' },
        ],
      })
      const [url, init] = lastFetch()
      expect(url).toBe('/api/support-core/thread')
      expect(init.method).toBe('GET')
      expect(init.credentials).toBe('include')
    })

    it('fetchChloeThread returns empty on error or malformed payload', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ error: 'down' }, 502))
      expect(await fetchChloeThread()).toEqual({ conversation: null, messages: [] })

      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ messages: 'not-an-array' }))
      expect(await fetchChloeThread()).toEqual({ conversation: null, messages: [] })
    })

    it('sendChloeThreadReply posts the message and returns the relayed reply', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        mockResponse({ text: 'I still need help', time: '2026-12-05T00:05:00Z', status: 'OPEN', reopened: false }, 201),
      )
      const result = await sendChloeThreadReply('I still need help')
      expect(result).toEqual({ ok: true, text: 'I still need help', time: '2026-12-05T00:05:00Z', status: 'OPEN', reopened: false })
      const [url, init] = lastFetch()
      expect(url).toBe('/api/support-core/thread')
      expect(init.method).toBe('POST')
      expect(init.credentials).toBe('include')
      expect(JSON.parse(init.body as string)).toEqual({ message: 'I still need help' })
    })

    it('sendChloeThreadReply returns ok false on error', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ error: 'down' }, 500))
      expect(await sendChloeThreadReply('hi')).toEqual({ ok: false, code: 'error' })

      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'))
      expect(await sendChloeThreadReply('hi')).toEqual({ ok: false, code: 'error' })
    })

    it('sendChloeThreadReply treats 429 as limit', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ error: 'down' }, 429))
      expect(await sendChloeThreadReply('hi')).toEqual({ ok: false, code: 'limit' })
    })

    it('sendChloeThreadReply treats 409 as closed', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ error: 'down' }, 409))
      expect(await sendChloeThreadReply('hi')).toEqual({ ok: false, code: 'closed' })
    })
  })

  describe('typing', () => {
    it('fetchChloeTyping gets typing status with cookies', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ typing: true, name: 'Prudence' }))
      const result = await fetchChloeTyping()
      expect(result).toEqual({ typing: true, name: 'Prudence' })
      const [url, init] = lastFetch()
      expect(url).toBe('/api/support-core/typing')
      expect(init.method).toBe('GET')
      expect(init.credentials).toBe('include')
    })

    it('fetchChloeTyping returns not typing when the name is missing', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ typing: true }))
      expect(await fetchChloeTyping()).toEqual({ typing: true, name: undefined })
    })

    it('fetchChloeTyping returns not typing on error', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ error: 'down' }, 502))
      expect(await fetchChloeTyping()).toEqual({ typing: false })

      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'))
      expect(await fetchChloeTyping()).toEqual({ typing: false })
    })
  })

  describe('loadEscalationThread', () => {
    it('returns data for an OPEN conversation', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        mockResponse({
          conversation: { status: 'OPEN' },
          messages: [{ text: 'hi', sender: 'support', time: '2026-12-05T00:00:00Z' }],
        }),
      )
      const result = await loadEscalationThread()
      expect(result).toEqual({
        status: 'OPEN',
        messages: [{ text: 'hi', sender: 'support', time: '2026-12-05T00:00:00Z' }],
      })
    })

    it('returns data for an IN_PROGRESS conversation', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        mockResponse({ conversation: { status: 'IN_PROGRESS' }, messages: [] }),
      )
      const result = await loadEscalationThread()
      expect(result).toEqual({ status: 'IN_PROGRESS', messages: [] })
    })

    it('returns null for a RESOLVED conversation', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        mockResponse({ conversation: { status: 'RESOLVED' }, messages: [] }),
      )
      expect(await loadEscalationThread()).toBeNull()
    })

    it('returns null for a CLOSED conversation', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        mockResponse({ conversation: { status: 'CLOSED' }, messages: [] }),
      )
      expect(await loadEscalationThread()).toBeNull()
    })

    it('returns null when conversation is null', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        mockResponse({ conversation: null, messages: [] }),
      )
      expect(await loadEscalationThread()).toBeNull()
    })

    it('returns null when fetch rejects', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'))
      expect(await loadEscalationThread()).toBeNull()
    })

    it('returns null on a non-OK response', async () => {
      ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(mockResponse({ error: 'down' }, 502))
      expect(await loadEscalationThread()).toBeNull()
    })
  })
})
