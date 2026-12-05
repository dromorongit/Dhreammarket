import { describe, it, expect } from 'vitest'
import { shouldShowChloe, handleKeyDown } from './chloe-decisions'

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
