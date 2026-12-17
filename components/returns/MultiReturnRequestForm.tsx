'use client'

import { useEffect, useState, useCallback } from 'react'
import Link from 'next/link'
import { Button } from '@/components/Button'
import { parseAmountToPesewas, formatGhs } from '@/lib/returns/ui/amount'
import { validateReturnForm, type ReturnFormFieldErrors } from '@/lib/returns/ui/form'
import { reasonLabel, REASON_ORDER, type ReturnReason } from '@/lib/returns/ui/reasons'
import { apiErrorToCopy, networkErrorCopy } from '@/lib/returns/ui/errors'

interface ReturnItem {
  id: string
  name: string
  price: number
  quantity: number
  imageUrl: string | null
  maxRefundAmount: string
  eligible: boolean
  reason?: string
}

interface MultiReturnRequestFormProps {
  items: ReturnItem[]
  order: { id: string; total: number; status: string; paymentStatus: string }
  windowDays: number
  vendorResponseHours: number
  defaultReason?: ReturnReason
  preselectedIds: Set<string>
}

export function MultiReturnRequestForm({
  items,
  order,
  windowDays,
  vendorResponseHours,
  defaultReason,
  preselectedIds,
}: MultiReturnRequestFormProps) {
  const eligibleItems = items.filter((i) => i.eligible)
  const ineligibleItems = items.filter((i) => !i.eligible)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    new Set(eligibleItems.map((i) => i.id).filter((id) => preselectedIds.has(id)))
  )
  const [reason, setReason] = useState(defaultReason ?? REASON_ORDER[0])
  // One amount per item, defaulting to that item's own share of what was paid.
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<ReturnFormFieldErrors>({})
  const [serverError, setServerError] = useState<{ message: string; action?: string } | null>(null)
  const [successIds, setSuccessIds] = useState<string[]>([])
  const [submitted, setSubmitted] = useState(false)

  useEffect(() => {
    const next: Record<string, string> = { ...amounts }
    let changed = false
    for (const id of selectedIds) {
      if (!(id in next)) {
        const item = items.find((i) => i.id === id)
        next[id] = item?.maxRefundAmount ?? ''
        changed = true
      }
    }
    if (changed) setAmounts(next)
  }, [selectedIds, items, amounts])

  const itemMaxPesewas = useCallback((id: string): number => {
    const item = items.find((i) => i.id === id)
    if (!item) return 0
    const r = parseAmountToPesewas(item.maxRefundAmount)
    return r.kind === 'ok' ? r.pesewas : 0
  }, [items])

  const overallMaxPesewas = useCallback(() => {
    let min = Infinity
    for (const id of selectedIds) {
      const r = itemMaxPesewas(id)
      if (r < min) min = r
    }
    return min === Infinity ? 0 : min
  }, [selectedIds, itemMaxPesewas])

  const defaultAmount = useCallback(() => {
    const max = overallMaxPesewas()
    return max > 0 ? (max / 100).toFixed(2) : '0'
  }, [overallMaxPesewas])

  const validate = useCallback((): boolean => {
    if (selectedIds.size === 0) {
      setFieldErrors({ reason: 'Select at least one item.' })
      return false
    }
    let ok = true
    const fieldErrors: ReturnFormFieldErrors = {}
    if (!reason) {
      fieldErrors.reason = 'Select a reason for the return'
      ok = false
    }
    for (const id of selectedIds) {
      const item = items.find((i) => i.id === id)
      const maxPesewas = itemMaxPesewas(id)
      const result = validateReturnForm({
        reason,
        requestedAmount: amounts[id] ?? '',
        quantity: 1,
        itemQuantity: 1,
        maxPesewas,
        maxRefundAmount: item?.maxRefundAmount ?? '0',
      })
      if (!result.ok) {
        ok = false
        if (result.fieldErrors.amount) {
          fieldErrors.amount = `${item?.name ?? id}: ${result.fieldErrors.amount}`
        }
        if (result.fieldErrors.reason && !fieldErrors.reason) {
          fieldErrors.reason = result.fieldErrors.reason
        }
      }
    }
    setFieldErrors(fieldErrors)
    return ok
  }, [selectedIds, reason, amounts, items, itemMaxPesewas])

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    setServerError(null)
    if (!validate()) return

    setSending(true)
    try {
      const body: any = {
        orderItemIds: Array.from(selectedIds),
        reason,
        amounts,
      }
      const response = await fetch('/api/returns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      let json: any = {}
      try {
        json = await response.json()
      } catch {
        /* ignore */
      }

      if (response.ok) {
        setSuccessIds((json.returnRequests ?? []).map((r: any) => r.id).filter(Boolean))
        return
      }

      const code = json.code
      if (response.status === 409 && code === 'OPEN_REQUEST_EXISTS') {
        setServerError(apiErrorToCopy(409, code))
        return
      }
      if (response.status === 400 && code === 'INVALID_AMOUNT') {
        setFieldErrors({ amount: 'The requested amount is invalid.' })
        return
      }
      if (response.status === 400 && code === 'PAYMENT_CAP_EXCEEDED') {
        setFieldErrors({ amount: 'The total claimed exceeds what was paid for this order.' })
        return
      }
      setServerError(apiErrorToCopy(response.status, code))
    } catch {
      setServerError(networkErrorCopy())
    } finally {
      setSending(false)
    }
  }

  if (successIds.length > 0) {
    return (
      <div className="space-y-3">
        <div className="w-12 h-12 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold mx-auto">
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-slate-900 text-center">Return request(s) opened</h2>
        <p className="text-sm text-slate-600 text-center">
          {successIds.length} return case(s) have been submitted. The seller will respond within {vendorResponseHours} hours.
        </p>
        <Link href={`/dashboard/customer/returns/${successIds[0]}`}>
          <Button variant="primary" fullWidth size="md">
            View return request
          </Button>
        </Link>
      </div>
    )
  }

  const toggleItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const isSelected = (id: string) => selectedIds.has(id)

  const amountError = fieldErrors.amount
  const reasonError = fieldErrors.reason && submitted ? fieldErrors.reason : null

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {serverError && (
        <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4">
          <p className="text-sm text-rose-800">{serverError.message}</p>
          {serverError.action && <p className="text-xs text-rose-600 mt-1">{serverError.action}</p>}
        </div>
      )}

      <div>
        <label htmlFor="return-reason" className="block text-sm font-medium text-slate-700">
          Reason for return
        </label>
        <select
          id="return-reason"
          defaultValue={reason}
          onChange={(e) => setReason(e.target.value as ReturnReason)}
          className="block w-full rounded-2xl border border-slate-200 bg-white/80 px-6 py-4 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-royal-blue/50 focus:border-royal-blue disabled:bg-slate-50 disabled:text-slate-400 cursor-not-allowed"
          disabled={sending}
        >
          {REASON_ORDER.map((r) => (
            <option key={r} value={r}>
              {reasonLabel(r)}
            </option>
          ))}
        </select>
        {reasonError && (
          <p id="reason-error" className="text-sm text-rose-600 mt-1" role="alert">{reasonError}</p>
        )}
      </div>

      <div>
        <label className="block text-sm font-medium text-slate-700 mb-2">
          Items to return ({selectedIds.size} of {eligibleItems.length} eligible)
        </label>
        <div className="space-y-2">
          {items.map((item) => {
            if (!item.eligible) {
              return (
                <div key={item.id} className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 bg-slate-50/50 opacity-60">
                  <input type="checkbox" disabled readOnly />
                  <div className="flex-1">
                    <p className="text-sm font-medium text-slate-900">{item.name}</p>
                    <p className="text-xs text-slate-500">
                      Not returnable: {item.reason ?? 'ineligible'}
                    </p>
                  </div>
                  <span className="text-xs text-rose-500 font-medium">Not eligible</span>
                </div>
              )
            }
            return (
              <div key={item.id} className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 bg-white">
                <input
                  type="checkbox"
                  checked={isSelected(item.id)}
                  onChange={() => toggleItem(item.id)}
                  className="rounded border-slate-300 text-royal-blue focus:ring-royal-blue"
                />
                <div className="flex-1">
                  <p className="text-sm font-medium text-slate-900">{item.name}</p>
                  <p className="text-xs text-slate-500">
                    Quantity {item.quantity} · {formatGhs(String(item.price))} each
                  </p>
                  <p className="text-xs text-slate-500">
                    Max refundable: {formatGhs(item.maxRefundAmount)}
                  </p>
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Refund amount</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amounts[item.id] ?? item.maxRefundAmount}
                    onChange={(e) => setAmounts({ ...amounts, [item.id]: e.target.value })}
                    className="block w-full rounded border border-slate-200 bg-white/80 px-2 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-royal-blue"
                    disabled={sending}
                  />
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div>
        <label className="block text-sm font-medium text-slate-700 mb-2">
          Each case holds that item&rsquo;s money until the return is resolved. The total you claim can never exceed
          what you paid for this order.
        </label>
        <p className="text-xs text-slate-500">
          Most you can claim for the selected items: {formatGhs(defaultAmount())} per item at most (each item capped at
          its own share of what was paid).
        </p>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <p className="text-sm text-slate-600">
          You have {windowDays} days from delivery to open a return. The seller has{' '}
          {vendorResponseHours} hours to respond. If the seller declines or does not respond, Dhream reviews the
          request.
        </p>
      </div>

      <div>
        <Button type="submit" variant="primary" size="lg" fullWidth disabled={sending || selectedIds.size === 0}>
          {sending ? 'Submitting...' : `Request Return (${selectedIds.size} item${selectedIds.size > 1 ? 's' : ''})`}
        </Button>
      </div>
    </form>
  )
}
