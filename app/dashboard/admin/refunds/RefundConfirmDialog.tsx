'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/Button'
import { Card, CardContent } from '@/components/Card'
import { formatCurrency } from '@/lib/currency'

export interface RefundConfirmDialogProps {
  bookingId: string
  paymentId?: string
  owed: number
  currency: string
  reason: string
  detection: string
}

type Stage = 'confirm' | 'submitting' | 'success' | 'error'

export function RefundConfirmDialog({ bookingId, paymentId, owed, currency, reason, detection }: RefundConfirmDialogProps) {
  const router = useRouter()
  const [stage, setStage] = useState<Stage>('confirm')
  const [reasonText, setReasonText] = useState(reason)
  const [paystackReference, setPaystackReference] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const confirmRefund = async () => {
    if (!reasonText.trim()) {
      setError('A reason is required')
      return
    }
    if (!paystackReference.trim()) {
      setError('A Paystack reference is required')
      return
    }
    if (!confirm) {
      setError('You must confirm the refund before marking it')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const response = await fetch(`/api/admin/bookings/${encodeURIComponent(bookingId)}/refund/mark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: owed,
          paystackReference: paystackReference.trim(),
          ...(paymentId ? { paymentId } : {}),
          confirm: true,
          note: reasonText.trim(),
        }),
      })
      const data = await response.json().catch(() => ({} as Record<string, unknown>))

      if (!response.ok) {
        setError((data.error as string | undefined) || 'Failed to mark refunded')
        setSubmitting(false)
        return
      }

      setStage('success')
      await router.refresh()
    } catch {
      setError('An error occurred while marking the refund')
    } finally {
      setSubmitting(false)
    }
  }

  const ghs = formatCurrency(owed)

  if (stage === 'success') {
    return (
      <Card variant="elevated" className="mt-6 text-center">
        <CardContent className="p-6 sm:p-8">
          <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center mx-auto mb-3 text-emerald-600">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-slate-900 mb-2">Refund Marked</h2>
          <p className="text-slate-600 text-sm mb-4">
            GHS {ghs} has been marked for refund of booking #{bookingId.slice(0, 8)}. It will be processed by the payment provider.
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
        <h2 className="text-lg font-semibold text-slate-900 mb-2">Mark Refunded</h2>
        <p className="text-sm text-slate-600 mb-3">
          Mark GHS <span className="font-semibold">{ghs}</span> as refunded for booking{' '}
          <span className="font-mono font-bold">#{bookingId.slice(0, 8)}</span>. A Paystack reference is required.
        </p>

        <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs font-medium text-slate-700 mb-1">Why this is owed</p>
          <p className="text-sm text-slate-600">{detection}</p>
        </div>

        <div className="mb-4">
          <label className="block text-sm font-medium text-slate-700 mb-2">Refund reason (required)</label>
          <textarea
            value={reasonText}
            onChange={(e) => setReasonText(e.target.value)}
            minLength={1}
            rows={3}
            className="block w-full min-h-[96px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-royal-blue focus:border-transparent"
          />
        </div>

        <div className="mb-4">
          <label className="block text-sm font-medium text-slate-700 mb-2">Paystack reference (required)</label>
          <input
            value={paystackReference}
            onChange={(e) => setPaystackReference(e.target.value)}
            placeholder="e.g. rf_abc123"
            className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-royal-blue focus:border-transparent"
          />
        </div>

        <div className="mb-4">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={confirm}
              onChange={(e) => setConfirm(e.target.checked)}
              className="rounded border-slate-300 text-royal-blue focus:ring-royal-blue"
            />
            I confirm this refund has been sent to the customer via Paystack. The booking will move to REFUNDED only when nothing is owed.
          </label>
        </div>

        <p className="text-xs text-slate-500 mb-4">
          Refunds are manual at launch. The amount is recorded and will be processed by the payment provider.
        </p>

        <div className="flex flex-col sm:flex-row gap-3 justify-end">
          <Button variant="outline" size="sm" onClick={() => window.location.reload()} disabled={submitting}>
            Cancel
          </Button>
          <Button size="sm" onClick={confirmRefund} disabled={submitting || !reasonText.trim() || !paystackReference.trim() || !confirm}>
            {submitting ? 'Marking...' : 'Mark refunded'}
          </Button>
        </div>

        {stage === 'error' && (
          <>
            <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800 text-sm">
              {error}
            </div>
            <div className="flex flex-col sm:flex-row gap-3 justify-end">
              <Button variant="outline" size="sm" onClick={() => setStage('confirm')}>
                Try again
              </Button>
              <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
                Close
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
