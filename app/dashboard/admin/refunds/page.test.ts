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

  it('retries through the admin booking refund route after a confirm step', () => {
    expect(src).toContain('RefundConfirmDialog')
    // The dialog posts to the booking admin refund route.
    expect(source('RefundConfirmDialog.tsx')).toContain('/api/admin/bookings/')
  })

  it('never retries manual check items and shows the Paystack reference to verify', () => {
    expect(src).toContain('detectOwed')
    expect(src).toContain('manualCheck')
    expect(src).toContain('do not resend to Paystack')
    expect(src).toContain('Verify this reference in Paystack')
    // The confirm step targets the booking admin refund route, not the
    // confirmRefund order endpoint.
    expect(src).not.toContain('confirmRefund')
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
      expect(dialog).toContain("stage === 'confirm'")
    })

    it('posts the policy-computed amount to the booking refund route', () => {
      expect(dialog).toContain('/api/admin/bookings/${')
      expect(dialog).toContain('{ reason: reasonText.trim(), amount: owed }')
      expect(dialog).toContain('Confirm refund')
      expect(dialog).toContain('Refund submitted')
    })

    it('requires a reason before confirming', () => {
      expect(dialog).toContain("'A reason is required'")
      expect(dialog).toContain('disabled={submitting || !reasonText.trim()}')
    })
  })
})
