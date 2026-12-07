import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { recordTyping, getTyping, clearTyping } from './typing'

describe('lib/support-core/typing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    clearTyping('conv-1')
    clearTyping('conv-2')
  })

  it('reports typing with the admin name after a ping', () => {
    recordTyping('conv-1', 'Prudence')
    expect(getTyping('conv-1')).toEqual({ typing: true, name: 'Prudence' })
  })

  it('re-recording refreshes the expiry', () => {
    recordTyping('conv-1', 'Prudence')
    vi.advanceTimersByTime(5000)
    recordTyping('conv-1', 'Prudence')
    vi.advanceTimersByTime(5000)
    expect(getTyping('conv-1')).toEqual({ typing: true, name: 'Prudence' })
  })

  it('expires after 6 seconds', () => {
    recordTyping('conv-1', 'Prudence')
    expect(getTyping('conv-1')).toEqual({ typing: true, name: 'Prudence' })

    vi.advanceTimersByTime(6000)
    expect(getTyping('conv-1')).toEqual({ typing: false })
  })

  it('is per-conversation', () => {
    recordTyping('conv-1', 'Prudence')
    expect(getTyping('conv-1')).toEqual({ typing: true, name: 'Prudence' })
    expect(getTyping('conv-2')).toEqual({ typing: false })
  })

  it('returns not typing for an unknown conversation', () => {
    expect(getTyping('no-such-conv')).toEqual({ typing: false })
  })

  it('supports an empty name', () => {
    recordTyping('conv-1', '')
    expect(getTyping('conv-1')).toEqual({ typing: true, name: '' })
  })
})
