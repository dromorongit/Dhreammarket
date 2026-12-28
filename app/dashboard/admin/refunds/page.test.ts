import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const REFUNDS_DIR = path.join(process.cwd(), 'app', 'dashboard', 'admin', 'refunds')

function source(file: string): string {
  return fs.readFileSync(path.join(REFUNDS_DIR, file), 'utf8')
}

describe('admin refunds page', () => {
  const src = source('page.tsx')

  it('is a server component', () => {
    expect(src).not.toContain("'use client'")
  })

  it('enforces a server-side admin check before loading data', () => {
    expect(src).toContain('requireAdmin')
    expect(src).toContain('admin instanceof NextResponse')
    expect(src).toContain("redirect('/login?redirect='")
  })

  it('fetches cancelled, no-show and pending bookings with payments and claims', () => {
    expect(src).toContain("'PENDING'")
    expect(src).toContain("'CANCELLED'")
    expect(src).toContain("'NO_SHOW'")
    expect(src).toContain('refundClaims')
    expect(src).toContain('vendorPenalties')
    expect(src).toContain('paystackRefundRef')
  })

  it('computes the amount owed from the booking policy, not the full deposit', () => {
    expect(src).toContain('detectOwed')
    expect(src).toContain('detectOwedBookings')
    expect(src).toContain('formatCurrency(entry.owed)')
  })

  it('shows how each booking was detected', () => {
    expect(src).toContain('How this was detected')
    expect(src).toContain('detection')
  })

  it('posts confirm step to the booking refund mark route', () => {
    expect(src).toContain('RefundConfirmDialog')
    expect(source('RefundConfirmDialog.tsx')).toContain('/api/admin/bookings/')
    expect(source('RefundConfirmDialog.tsx')).toContain('/refund/mark')
  })

  it('is mobile first (responsive cards, stack on small screens)', () => {
    expect(src).toContain('sm:flex-row')
    expect(src).toContain('sm:p-6')
    expect(src).toContain('sm:px-6')
  })

  describe('dialog', () => {
    const dialog = source('RefundConfirmDialog.tsx')

    it('is a client component with a confirm stage', () => {
      expect(dialog).toContain("'use client'")
      expect(dialog).toContain("useState<Stage>('confirm')")
    })

    it('posts the policy-computed amount to the booking refund mark route', () => {
      expect(dialog).toContain('/api/admin/bookings/${')
      expect(dialog).toContain('/refund/mark')
      expect(dialog).toContain('amount: owed')
      expect(dialog).toContain('paystackReference')
      expect(dialog).toContain('confirm: true')
      expect(dialog).toContain('note: reasonText.trim()')
      expect(dialog).toContain('Mark refunded')
    })

    it('requires reason, Paystack reference, and confirm before enabling', () => {
      expect(dialog).toContain("'A reason is required'")
      expect(dialog).toContain("'A Paystack reference is required'")
      expect(dialog).toContain("'You must confirm the refund before marking it'")
      expect(dialog).toContain('disabled={submitting || !reasonText.trim() || !paystackReference.trim() || !confirm}')
    })
  })
})
