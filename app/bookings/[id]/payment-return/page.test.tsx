import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'

const SOURCE = readFileSync(path.join(process.cwd(), 'app/bookings/[id]/payment-return/page.tsx'), 'utf8')
const flat = SOURCE.replace(/\s+/g, ' ')

describe('payment-return page polling', () => {
  it('keeps polling on non-ok responses instead of terminal failure', () => {
    expect(SOURCE).toContain('if (!res.ok)')
    expect(flat).toContain('schedulePoll(delayMs)')
    expect(flat).not.toContain("setStatus('ERROR')")
  })

  it('respects Retry-After header on 429', () => {
    expect(SOURCE).toContain("res.headers.get('Retry-After')")
    expect(flat).toContain('parseInt(retryAfter, 10) * 1000')
  })

  it('caps total polling time and gives up to UNKNOWN', () => {
    expect(SOURCE).toContain('MAX_POLL_TIME_MS')
    expect(SOURCE).toContain('90 * 1000')
    expect(flat).toContain("setStatus('UNKNOWN')")
  })

  it('unknown state tells customer not to pay again', () => {
    expect(SOURCE).toContain("Don't pay again")
    expect(SOURCE).toContain('Check again')
    expect(SOURCE).toContain('View bookings')
  })

  it('unknown state never offers Book Again / pay again', () => {
    expect(SOURCE).toContain('Check again')
    expect(SOURCE).toContain("Don't pay again")
    // Book Again appears only in the FAILED (actual failure) block, never in UNKNOWN
    expect((SOURCE.match(/Book Again/g) ?? []).length).toBe(1)
    expect((SOURCE.match(/Check again/g) ?? []).length).toBe(1)
  })

  it('"Payment Not Completed" only for actual server failures', () => {
    expect(SOURCE).toContain('Payment Not Completed')
    expect(flat).toContain("FAILED_STATUSES.has(data.status)")
    expect(flat).toContain("'FAILED', 'ABANDONED', 'CANCELLED'")
    expect(flat).not.toContain("'FAILED', 'ABANDONED', 'CANCELLED', 'AMOUNT_MISMATCH'")
    expect(flat).toContain("setStatus('FAILED')")
    expect(flat).toContain('Payment Confirmation Pending')
  })

  it('AMOUNT_MISMATCH/REVIEW is terminal but shows review, not Book Again', () => {
    expect(flat).toContain("data.status === 'AMOUNT_MISMATCH' || data.status === 'REVIEW'")
    expect(flat).toContain("setStatus('REVIEW')")
    expect(SOURCE).toContain('Payment Needs Review')
    expect(SOURCE).toContain("Your payment needs review. Don't pay again. Contact support.")
    // Book Again appears only in FAILED block; AMOUNT_MISMATCH/REVIEW block has none
    expect((SOURCE.match(/Book Again/g) ?? []).length).toBe(1)
    // No retry / check-again button in REVIEW block
    expect(SOURCE.match(/Check again/g) ?? []).toHaveLength(1)
  })

  it('network errors keep polling rather than failing', () => {
    expect(flat).toContain('} catch {')
    expect(flat).toContain('schedulePoll(DEFAULT_POLL_INTERVAL_MS)')
  })

  it('unpaid / no-payment server results are terminal', () => {
    expect(flat).toContain("data.status === 'NO_PAYMENT'")
    expect(flat).toContain("setStatus('NO_PAYMENT')")
  })

  it('paid server result is terminal', () => {
    expect(flat).toContain("data.status === 'PAID'")
    expect(flat).toContain("setStatus('PAID')")
  })
})
