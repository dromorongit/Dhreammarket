'use client'

import { useState } from 'react'
import { Button } from '@/components/Button'
import { Card, CardContent } from '@/components/Card'
import { formatCurrency } from '@/lib/currency'

export type ManualCheckAction = 'refunded' | 'not-refunded'

interface ManualCheckActionDialogProps {
  bookingId: string
  paymentId: string
  reserved: number
  currency: string
  action: ManualCheckAction
}

type Stage = 'confirm' | 'submitting' | 'success' | 'error'

export function ManualCheckActionDialog({
  bookingId,
  paymentId,
  reserved,
  currency,
  action,
}: ManualCheckActionDialogProps) {
  const [stage, setStage] = useState<Stage>('confirm')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const isRefunded = action === 'refunded'
  const endpoint = `/api/admin/bookings/${encodeURIComponent(bookingId)}/payments/${encodeURIComponent(paymentId)}/manual-check/${isRefunded ? 'mark-refunded' : 'mark-not-refunded'}`
  const title = isRefunded ? 'Paystack shows refunded' : 'Paystack shows not refunded'
  const bodyText = isRefunded
    ? 'Mark this payment as refunded and move the booking to REFUNDED. No Paystack call is made.'
    : 'Release the reserved amount and clear the manual check flag so the refund can be retried. No automatic resend.'
  const confirmLabel = isRefunded ? 'Mark refunded' : 'Release reservation'
  const successTitle = isRefunded ? 'Marked refunded' : 'Reservation released'
  const ghs = formatCurrency(reserved)

  const confirmAction = async () => {
    if (!note.trim()) {
      setError('A note is required')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: note.trim(), confirm: true }),
      })
      const data = await response.json().catch(() => ({} as Record<string, unknown>))
      if (!response.ok) {
        setError((data.error as string | undefined) || 'Action failed')
        setSubmitting(false)
        return
      }
      setStage('success')
    } catch {
      setError('An error occurred')
    } finally {
      setSubmitting(false)
    }
  }

  const icon = (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
    </svg>
  )

  if (stage === 'success') {
    return (
      <Card variant="elevated" className="mt-6 text-center">
        <CardContent className="p-6 sm:p-8">
          <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center mx-auto mb-3 text-emerald-600">
            {icon}
          </div>
          <h2 className="text-lg font-semibold text-slate-900 mb-2">{successTitle}</h2>
          <p className="text-slate-600 text-sm mb-4">
            {ghs} for booking <span className="font-mono font-bold">#{bookingId.slice(0, 8)}</span>. Reload the list to see the change.
          </p>
          <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
            Close
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card variant="elevated" className="mt-6">
      <CardContent className="p-4 sm:p-6">
        <h2 className="text-lg font-semibold text-slate-900 mb-2">{title}</h2>
        <p className="text-sm text-slate-600 mb-3">{bodyText}</p>
        <p className="text-xs font-medium text-slate-700 mb-1">
          Reserved: <span className="font-semibold">{ghs}</span>
        </p>

        {stage === 'confirm' && (
          <>
            <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <p className="text-xs font-medium text-slate-700 mb-1">Why this action</p>
              <p className="text-sm text-slate-600">
                {isRefunded
                  ? 'You confirmed the refund in Paystack. The booking will be moved to REFUNDED.'
                  : 'Paystack shows the refund was not sent. The reservation will be released and the refund can be retried.'}
              </p>
            </div>

            <div className="mb-4">
              <label className="block text-sm font-medium text-slate-700 mb-2">Note (required)</label>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                minLength={1}
                rows={3}
                className="block w-full min-h-[96px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-royal-blue focus:border-transparent"
              />
            </div>

            <p className="text-xs text-slate-500 mb-4">
              This cannot be undone and no Paystack call is made.
            </p>

            <div className="flex flex-col sm:flex-row gap-3 justify-end">
              <Button variant="outline" size="sm" onClick={() => window.location.reload()} disabled={submitting}>
                Cancel
              </Button>
              <Button size="sm" onClick={confirmAction} disabled={submitting || !note.trim()}>
                {submitting ? 'Working...' : confirmLabel}
              </Button>
            </div>
          </>
        )}

        {stage === 'error' && (
          <>
            <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800 text-sm">
              {error}
            </div>
            <div className="flex flex-col sm:flex-row gap-3 justify-end">
              <Button variant="outline" size="sm" onClick={() => setStage('confirm')} disabled={submitting}>
                Try again
              </Button>
              <Button variant="outline" size="sm" onClick={() => window.location.reload()} disabled={submitting}>
                Close
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
