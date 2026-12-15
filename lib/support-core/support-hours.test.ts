import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { isWithinSupportHours, SUPPORT_HOURS_TEXT } from './support-hours'

describe('SUPPORT_HOURS_TEXT', () => {
  it('is the fixed hours string', () => {
    expect(SUPPORT_HOURS_TEXT).toBe('Monday to Friday, 9am to 6pm GMT')
  })
})

describe('isWithinSupportHours', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function set(iso: string) {
    vi.setSystemTime(new Date(iso))
  }

  it('Monday 08:59:59 UTC is false', () => {
    set('2026-12-14T08:59:59Z')
    expect(isWithinSupportHours(new Date())).toBe(false)
  })

  it('Monday 09:00:00 UTC is true', () => {
    set('2026-12-14T09:00:00Z')
    expect(isWithinSupportHours(new Date())).toBe(true)
  })

  it('Friday 17:59:59 UTC is true', () => {
    set('2026-12-18T17:59:59Z')
    expect(isWithinSupportHours(new Date())).toBe(true)
  })

  it('Friday 18:00:00 UTC is false', () => {
    set('2026-12-18T18:00:00Z')
    expect(isWithinSupportHours(new Date())).toBe(false)
  })

  it('Saturday noon is false', () => {
    set('2026-12-19T12:00:00Z')
    expect(isWithinSupportHours(new Date())).toBe(false)
  })

  it('Sunday noon is false', () => {
    set('2026-12-20T12:00:00Z')
    expect(isWithinSupportHours(new Date())).toBe(false)
  })

  it('Monday 00:00 is false', () => {
    set('2026-12-14T00:00:00Z')
    expect(isWithinSupportHours(new Date())).toBe(false)
  })

  it('a mid-week noon is true', () => {
    set('2026-12-15T12:00:00Z')
    expect(isWithinSupportHours(new Date())).toBe(true)
  })

  it('behaves the same across a month boundary', () => {
    set('2026-12-31T12:00:00Z')
    expect(isWithinSupportHours(new Date())).toBe(true)
    set('2027-01-02T12:00:00Z')
    expect(isWithinSupportHours(new Date())).toBe(false)
  })
})
