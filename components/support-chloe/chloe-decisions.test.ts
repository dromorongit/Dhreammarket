import { describe, it, expect } from 'vitest'
import { shouldShowChloe, handleKeyDown, shouldOpenThreadOnLoad, shouldOpenThreadOnOpen, shouldShowOfflineBanner, computeKeyboardOffset } from './chloe-decisions'

describe('shouldShowChloe', () => {
  it('flag off keeps the old widget', () => {
    expect(shouldShowChloe(false, false)).toBe(false)
    expect(shouldShowChloe(false, true)).toBe(false)
  })

  it('logged-in visitor keeps the old widget', () => {
    expect(shouldShowChloe(true, true)).toBe(false)
  })

  it('flag on with no session shows Chloe', () => {
    expect(shouldShowChloe(true, false)).toBe(true)
  })
})

describe('handleKeyDown', () => {
  it('calls onSend and preventDefault on Enter without shift', () => {
    let sent = false
    let prevented = false
    handleKeyDown(
      { key: 'Enter', shiftKey: false, preventDefault: () => (prevented = true) },
      () => (sent = true),
    )
    expect(sent).toBe(true)
    expect(prevented).toBe(true)
  })

  it('ignores shift+Enter', () => {
    let sent = false
    handleKeyDown({ key: 'Enter', shiftKey: true, preventDefault: () => {} }, () => (sent = true))
    expect(sent).toBe(false)
  })

  it('ignores other keys', () => {
    let sent = false
    handleKeyDown({ key: ' ', shiftKey: false, preventDefault: () => {} }, () => (sent = true))
    expect(sent).toBe(false)
  })
})

describe('shouldOpenThreadOnLoad', () => {
  it('opens the thread on initial load with an OPEN conversation and the widget open', () => {
    expect(shouldOpenThreadOnLoad({ initial: true, hasConversation: true, status: 'OPEN', widgetClosed: false })).toBe(true)
  })

  it('opens the thread on initial load with IN_PROGRESS and RESOLVED', () => {
    expect(shouldOpenThreadOnLoad({ initial: true, hasConversation: true, status: 'IN_PROGRESS', widgetClosed: false })).toBe(true)
    expect(shouldOpenThreadOnLoad({ initial: true, hasConversation: true, status: 'RESOLVED', widgetClosed: false })).toBe(true)
  })

  it('does not open the thread on initial load when the conversation is CLOSED', () => {
    expect(shouldOpenThreadOnLoad({ initial: true, hasConversation: true, status: 'CLOSED', widgetClosed: false })).toBe(false)
  })

  it('does not open the thread when the widget is closed', () => {
    expect(shouldOpenThreadOnLoad({ initial: true, hasConversation: true, status: 'OPEN', widgetClosed: true })).toBe(false)
  })

  it('does not open the thread on initial load with no conversation', () => {
    expect(shouldOpenThreadOnLoad({ initial: true, hasConversation: false, status: 'OPEN', widgetClosed: false })).toBe(false)
  })

  it('returns false when initial is false for every status', () => {
    for (const status of ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']) {
      expect(shouldOpenThreadOnLoad({ initial: false, hasConversation: true, status, widgetClosed: false })).toBe(false)
    }
  })
})

describe('shouldOpenThreadOnOpen', () => {
  it('opens the thread on closed to welcome with OPEN', () => {
    expect(shouldOpenThreadOnOpen({ prevView: 'closed', view: 'welcome', threadStatus: 'OPEN' })).toBe(true)
  })

  it('opens the thread on closed to welcome with IN_PROGRESS and RESOLVED', () => {
    expect(shouldOpenThreadOnOpen({ prevView: 'closed', view: 'welcome', threadStatus: 'IN_PROGRESS' })).toBe(true)
    expect(shouldOpenThreadOnOpen({ prevView: 'closed', view: 'welcome', threadStatus: 'RESOLVED' })).toBe(true)
  })

  it('does not open the thread on closed to welcome with CLOSED', () => {
    expect(shouldOpenThreadOnOpen({ prevView: 'closed', view: 'welcome', threadStatus: 'CLOSED' })).toBe(false)
  })

  it('does not open the thread on closed to welcome with null or empty status', () => {
    expect(shouldOpenThreadOnOpen({ prevView: 'closed', view: 'welcome', threadStatus: '' })).toBe(false)
  })

  it('does not open the thread on welcome to chat', () => {
    expect(shouldOpenThreadOnOpen({ prevView: 'welcome', view: 'chat', threadStatus: 'OPEN' })).toBe(false)
  })

  it('does not open the thread on closed to thread', () => {
    expect(shouldOpenThreadOnOpen({ prevView: 'closed', view: 'thread', threadStatus: 'OPEN' })).toBe(false)
  })

  it('does not open the thread on chat to contacts', () => {
    expect(shouldOpenThreadOnOpen({ prevView: 'chat', view: 'contacts', threadStatus: 'OPEN' })).toBe(false)
  })
})

describe('shouldShowOfflineBanner', () => {
  const mondayNoon = new Date('2026-12-14T12:00:00Z')
  const mondayEight = new Date('2026-12-14T08:00:00Z')
  const saturdayNoon = new Date('2026-12-19T12:00:00Z')

  it('is false inside hours for every view', () => {
    for (const view of ['welcome', 'chat', 'thread', 'contacts'] as const) {
      expect(shouldShowOfflineBanner(mondayNoon, view)).toBe(false)
    }
  })

  it('is true outside hours for welcome, chat, thread and contacts', () => {
    for (const view of ['welcome', 'chat', 'thread', 'contacts'] as const) {
      expect(shouldShowOfflineBanner(mondayEight, view)).toBe(true)
      expect(shouldShowOfflineBanner(saturdayNoon, view)).toBe(true)
    }
  })

  it('is false for closed whether inside or outside hours', () => {
    expect(shouldShowOfflineBanner(mondayNoon, 'closed')).toBe(false)
    expect(shouldShowOfflineBanner(mondayEight, 'closed')).toBe(false)
    expect(shouldShowOfflineBanner(saturdayNoon, 'closed')).toBe(false)
  })
})

describe('computeKeyboardOffset', () => {
  it('returns 0 when no keyboard (layoutHeight === visualHeight, offsetTop === 0)', () => {
    expect(computeKeyboardOffset({ layoutHeight: 600, visualHeight: 600, visualOffsetTop: 0 })).toBe(0)
  })

  it('returns keyboard height when visualHeight is reduced by keyboard', () => {
    expect(computeKeyboardOffset({ layoutHeight: 600, visualHeight: 300, visualOffsetTop: 0 })).toBe(300)
  })

  it('clamps negative results to 0', () => {
    expect(computeKeyboardOffset({ layoutHeight: 300, visualHeight: 600, visualOffsetTop: 0 })).toBe(0)
  })

  it('subtracts visualOffsetTop from the offset', () => {
    expect(computeKeyboardOffset({ layoutHeight: 600, visualHeight: 400, visualOffsetTop: 50 })).toBe(150)
  })

  it('returns 0 for NaN inputs', () => {
    expect(computeKeyboardOffset({ layoutHeight: NaN, visualHeight: 600, visualOffsetTop: 0 })).toBe(0)
    expect(computeKeyboardOffset({ layoutHeight: 600, visualHeight: NaN, visualOffsetTop: 0 })).toBe(0)
    expect(computeKeyboardOffset({ layoutHeight: 600, visualHeight: 600, visualOffsetTop: NaN })).toBe(0)
  })

  it('returns 0 for Infinity inputs', () => {
    expect(computeKeyboardOffset({ layoutHeight: Infinity, visualHeight: 600, visualOffsetTop: 0 })).toBe(0)
    expect(computeKeyboardOffset({ layoutHeight: 600, visualHeight: Infinity, visualOffsetTop: 0 })).toBe(0)
    expect(computeKeyboardOffset({ layoutHeight: 600, visualHeight: 600, visualOffsetTop: Infinity })).toBe(0)
  })

  it('returns 0 for undefined inputs', () => {
    expect(computeKeyboardOffset({ layoutHeight: undefined as any, visualHeight: 600, visualOffsetTop: 0 })).toBe(0)
    expect(computeKeyboardOffset({ layoutHeight: 600, visualHeight: undefined as any, visualOffsetTop: 0 })).toBe(0)
    expect(computeKeyboardOffset({ layoutHeight: 600, visualHeight: 600, visualOffsetTop: undefined as any })).toBe(0)
  })
})
