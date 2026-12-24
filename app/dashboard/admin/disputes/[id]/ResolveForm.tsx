'use client'

import { useState } from 'react'
import { Button } from '@/components/Button'
import { Card, CardContent } from '@/components/Card'
import { Input } from '@/components/Input'
import { formatCurrency } from '@/lib/currency'
import {
  computePreview,
  createSubmitGuard,
  totalRemainingPesewas,
  toPesewas,
  pesewasToGhs,
  type DisputePayment,
} from '@/lib/dispute-resolution'

export interface ResolveFormProps {
  disputeId: string
  booking: {
    id: string
    status: string
    totalAmount: number
    currency: string
    payments: DisputePayment[]
  }
}

const OUTCOMES: Array<{ value: 'CUSTOMER' | 'VENDOR' | 'SPLIT'; label: string }> = [
  { value: 'CUSTOMER', label: 'Refund customer (in full)' },
  { value: 'VENDOR', label: 'No refund (complete booking)' },
  { value: 'SPLIT', label: 'Split refund (shared fault)' },
]

type Stage = 'form' | 'confirm' | 'success' | 'error'

export function DisputeResolveForm({ disputeId, booking }: ResolveFormProps) {
  const [outcome, setOutcome] = useState<'CUSTOMER' | 'VENDOR' | 'SPLIT'>('CUSTOMER')
  const [notes, setNotes] = useState('')
  const [amount, setAmount] = useState('')
  const [percent, setPercent] = useState('')
  const [stage, setStage] = useState<Stage>('form')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [preview, setPreview] = useState<{
    refundToCustomerPesewas: number
    leftToVendorPesewas: number
  } | null>(null)
  const guard = createSubmitGuard()

  const remaining = totalRemainingPesewas(booking.payments)

  const splitMode = outcome === 'SPLIT'

  const validate = (): boolean => {
    if (!outcome) return false
    if (!notes.trim()) return false
    if (splitMode) {
      const amt = amount.trim()
      const pct = percent.trim()
      if (amt === '' && pct === '') return false
      if (pct !== '') {
        const n = Number(pct)
        if (!Number.isFinite(n) || n < 0 || n > 100) return false
      }
    }
    return true
  }

  const goToConfirm = () => {
    setError(null)
    if (!validate()) {
      setError('Outcome and notes are required. For a split, provide amount or percent.')
      return
    }
    const parsedAmount = amount.trim() === '' ? undefined : Number(amount)
    const parsedPercent = percent.trim() === '' ? undefined : Number(percent)
    setPreview(computePreview({ outcome, amount: parsedAmount, percent: parsedPercent, totalRemainingPesewas: remaining }))
    setStage('confirm')
  }

  const handleResolve = async () => {
    if (!preview) return
    if (!guard.trySubmit()) return // block double submit
    setSubmitting(true)
    setError(null)
    try {
      const body: Record<string, unknown> = { outcome, notes: notes.trim() }
      if (outcome === 'SPLIT') {
        if (percent.trim() !== '') body.percent = Number(percent)
        else if (amount.trim() !== '') body.amount = Number(amount)
      }
      const res = await fetch(`/api/admin/disputes/${disputeId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error || 'Failed to resolve dispute')
        guard.reset()
        return
      }
      setStage('success')
    } catch {
      setError('An error occurred while resolving the dispute')
      guard.reset()
    } finally {
      setSubmitting(false)
    }
  }

  const ghs = (pesewas: number) => formatCurrency(pesewasToGhs(pesewas))

  if (stage === 'success') {
    return (
      <Card variant="elevated" className="mt-6">
        <CardContent className="p-6 text-center">
          <div className="w-12 h-12 rounded-full bg-emerald-100 flex items-center justify-center mx-auto mb-4 text-emerald-600">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-slate-900 mb-2">Dispute resolved</h2>
          <p className="text-slate-600 text-sm">
            Refund to customer: <span className="font-medium">{ghs(preview!.refundToCustomerPesewas)}</span>,{' '}
            left to vendor: <span className="font-medium">{ghs(preview!.leftToVendorPesewas)}</span>
          </p>
        </CardContent>
      </Card>
    )
  }

  const previewVisible = stage === 'confirm' && !!preview

  return (
    <Card variant="elevated" className="mt-6">
      <CardContent className="p-6">
        <h2 className="text-lg font-semibold text-slate-900 mb-4">Resolve dispute</h2>
        <p className="text-sm text-slate-600 mb-6">
          Choose the outcome the platform will enforce. Only outcomes accepted by the disputes API may be selected.
        </p>

        {stage === 'form' && (
          <>
            <div className="mb-4">
              <label className="block text-sm font-medium text-slate-700 mb-2">Outcome</label>
              <div className="space-y-2">
                {OUTCOMES.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    onClick={() => {
                      setOutcome(o.value)
                      setError(null)
                    }}
                    className={`w-full text-left px-4 py-3 rounded-lg border transition-colors ${
                      outcome === o.value
                        ? 'bg-royal-blue/10 border-royal-blue text-royal-blue'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mb-4">
              <label className="block text-sm font-medium text-slate-700 mb-2">Admin notes (required)</label>
              <Input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Why this outcome?"
                className="min-h-[100px]"
              />
            </div>

            {splitMode && (
              <div className="mb-4 grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-2">Refund amount (GHS)</label>
                  <Input
                    type="number"
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0.00"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-2">Refund percent</label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={percent}
                    onChange={(e) => setPercent(e.target.value)}
                    placeholder="0-100"
                  />
                </div>
              </div>
            )}

            {!splitMode && outcome === 'CUSTOMER' && (
              <div className="mb-4 p-3 rounded-lg bg-blue-50 border border-blue-100 text-sm text-blue-800">
                Full refund: customer receives GH₵ {ghs(remaining).split(' ')[1] ?? ghs(remaining)}, vendor keeps GH₵ 0.00
              </div>
            )}
            {!splitMode && outcome === 'VENDOR' && (
              <div className="mb-4 p-3 rounded-lg bg-emerald-50 border border-emerald-100 text-sm text-emerald-800">
                No refund: customer receives GH₵ 0.00, vendor keeps GH₵ {ghs(remaining).split(' ')[1] ?? ghs(remaining)}
              </div>
            )}

            {error && (
              <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800 text-sm">
                {error}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3 justify-end">
              <Button variant="outline" onClick={() => setStage('form')}>
                Cancel
              </Button>
              <Button onClick={goToConfirm} disabled={!validate() || submitting}>
                {submitting ? 'Working...' : 'Continue to confirm'}
              </Button>
            </div>
          </>
        )}

        {previewVisible && (
          <>
            <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-6">
              <h3 className="text-sm font-semibold text-slate-700 mb-4">Confirm resolution</h3>
              <p className="text-sm text-slate-600 mb-1">
                This will refund the customer and complete/refund the booking. It cannot be undone.
              </p>
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-200">
                  <tr>
                    <td className="py-3 text-slate-600">Refund to customer</td>
                    <td className="py-3 text-right font-semibold text-slate-900">
                      {ghs(preview.refundToCustomerPesewas)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3 text-slate-600">Left to vendor</td>
                    <td className="py-3 text-right font-semibold text-slate-900">
                      {ghs(preview.leftToVendorPesewas)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 justify-end">
              <Button variant="outline" onClick={() => setStage('form')}>
                Edit
              </Button>
              <Button variant="danger" onClick={handleResolve} disabled={submitting}>
                {submitting ? 'Resolving...' : 'Confirm resolve'}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
