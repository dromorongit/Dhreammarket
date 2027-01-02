'use client'

import { useState } from 'react'
import { Card, CardContent } from '@/components/Card'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Input } from '@/components/Input'
import { formatCurrency } from '@/lib/currency'

interface BookingCardProps {
  booking: {
    id: string
    status: string
    source: string
    startAt: string
    endAt: string
    totalAmount: number
    depositAmount: number
    balanceDue: number
    servicePrice: number
    quantity: number
    guestName: string | null
    guestPhone: string | null
    checkedInAt: string | null
    cancelledAt: string | null
    completedAt: string | null
    noShowAt: string | null
    rescheduledAt: string | null
    service: {
      id: string
      title: string
      slug: string
      thumbnail: string | null
    }
    customer: {
      id: string
      email: string
      profile: { firstName: string | null; lastName: string | null; avatar: string | null } | null
    } | null
    slot: {
      id: string
      startAt: string
      endAt: string
      price: number
      currency: string
    }
    payments: Array<{
      id: string
      amount: number
      currency: string
      status: string
      reference: string
      method: string | null
      paidAt: string | null
    }>
  }
  formatTime: (date: Date) => string
  formatCurrency: (amount: number) => string
  getStatusLabel: (status: string) => string
  getSourceLabel: (source: string) => string
  getStatusVariant: (status: string) => 'default' | 'success' | 'warning' | 'danger' | 'info'
  getSourceVariant: (source: string) => 'default' | 'success' | 'warning' | 'danger' | 'info'
  onRefresh: () => void
}

const ACTION_LABELS: Record<string, string> = {
  confirm: 'Confirm',
  decline: 'Decline',
  'check-in': 'Start Service',
  complete: 'Complete',
  'no-show': 'Mark No-Show',
  cancel: 'Cancel',
  reschedule: 'Reschedule',
  dispute: 'Dispute',
}

export function BookingCard({
  booking,
  formatTime,
  formatCurrency,
  getStatusLabel,
  getSourceLabel,
  getStatusVariant,
  getSourceVariant,
  onRefresh,
}: BookingCardProps) {
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [showCancelPreview, setShowCancelPreview] = useState(false)
  const [showRescheduleModal, setShowRescheduleModal] = useState(false)
  const [showDeclineModal, setShowDeclineModal] = useState(false)
  const [showCompleteConfirm, setShowCompleteConfirm] = useState(false)
  const [refundPreview, setRefundPreview] = useState<{
    refundPct: number
    refundAmount: number
    reason: string
  } | null>(null)

  const startAt = new Date(booking.startAt)
  const endAt = new Date(booking.endAt)
  const now = new Date()

  const customerName = booking.customer?.profile
    ? `${booking.customer.profile.firstName} ${booking.customer.profile.lastName}`.trim()
    : null
  const displayName = customerName || booking.guestName || 'Guest'

  const paidAmount = booking.payments
    .filter(p => p.status === 'PAID')
    .reduce((sum, p) => sum + p.amount, 0)

  const balanceDue = Math.max(0, booking.totalAmount - paidAmount)

  const isPast = endAt < now
  const isCurrent = startAt <= now && endAt >= now
  const isFuture = startAt > now

  const getAvailableActions = () => {
    const actions: string[] = []
    const status = booking.status

    switch (status) {
      case 'PENDING':
        if (booking.source === 'ONLINE') {
          actions.push('confirm', 'decline')
        }
        actions.push('cancel')
        break
      case 'CONFIRMED':
      case 'RESCHEDULED':
        if (isCurrent || isPast) {
          actions.push('check-in')
        }
        if (!booking.completedAt && (booking.source !== 'ONLINE' || !!booking.checkedInAt)) {
          actions.push('complete')
        }
        if (!isPast) {
          actions.push('cancel', 'reschedule')
        }
        if (isPast && !booking.checkedInAt) {
          actions.push('no-show')
        }
        break
      case 'NO_SHOW':
      case 'COMPLETED':
        actions.push('dispute')
        break
    }
    return actions
  }

  const handleAction = async (action: string) => {
    setActionLoading(action)
    try {
      let body: Record<string, unknown> = { action }
      if (action === 'cancel') {
        body.reason = 'Cancelled by vendor'
      } else if (action === 'decline') {
        body.reason = 'Declined by vendor'
      }

      const res = await fetch(`/api/bookings/${booking.id}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      if (res.ok) {
        onRefresh()
      } else {
        const data = await res.json()
        alert(data.error || `Failed to ${action}`)
      }
    } catch (err) {
      console.error(`Error ${action}:`, err)
      alert('An error occurred')
    } finally {
      setActionLoading(null)
    }
  }

  const handleCancelPreview = async () => {
    try {
      const res = await fetch(`/api/bookings/${booking.id}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', reason: 'Cancelled by vendor', preview: true }),
      })

      if (res.ok) {
        const data = await res.json()
        setRefundPreview(data.refundPreview)
        setShowCancelPreview(true)
      } else {
        const data = await res.json()
        alert(data.error || 'Failed to get refund preview')
      }
    } catch (err) {
      console.error('Error getting refund preview:', err)
      alert('An error occurred')
    }
  }

  const confirmCancel = async () => {
    setShowCancelPreview(false)
    await handleAction('cancel')
  }

  const availableActions = getAvailableActions()

  return (
    <Card variant="elevated" className="p-4">
      <div className="flex items-start gap-4">
        <div className="flex-shrink-0 w-16 h-16 rounded-xl bg-slate-100 overflow-hidden relative">
          {booking.service.thumbnail ? (
            <img
              src={booking.service.thumbnail}
              alt={booking.service.title}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-slate-400">
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 13.255A23.931 23.931 0 0112 21c-2.794 0-5.37-.634-7.74-1.746M9 12a4 4 0 11-8 0 4 4 0 018 0z" />
              </svg>
            </div>
          )}
          {isCurrent && (
            <div className="absolute top-1 right-1">
              <Badge variant="success" size="sm" className="animate-pulse">
                Live
              </Badge>
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex-1 min-w-0">
              <h3 className="font-semibold text-slate-900 truncate">{booking.service.title}</h3>
              <p className="text-sm text-slate-500 truncate">{displayName}</p>
            </div>
            <div className="flex flex-col items-end gap-1 flex-shrink-0">
              <Badge variant={getStatusVariant(booking.status)} size="sm">
                {getStatusLabel(booking.status)}
              </Badge>
              <Badge variant={getSourceVariant(booking.source)} size="sm" className="bg-slate-100 text-slate-700 border-slate-200">
                {getSourceLabel(booking.source)}
              </Badge>
            </div>
          </div>

          <div className="flex items-center gap-4 text-sm text-slate-500">
            <span className="flex items-center gap-1">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              {formatTime(startAt)} – {formatTime(endAt)}
            </span>
            <span className="flex items-center gap-1">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
              {booking.quantity} guest{booking.quantity > 1 ? 's' : ''}
            </span>
          </div>

          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {paidAmount > 0 && (
                <span className="text-sm font-medium text-emerald-600">
                  Paid: {formatCurrency(paidAmount)}
                </span>
              )}
              {balanceDue > 0 && (
                <span className="text-sm font-medium text-amber-600">
                  Balance: {formatCurrency(balanceDue)}
                </span>
              )}
              {paidAmount === 0 && balanceDue === 0 && (
                <span className="text-sm text-slate-400">No payment</span>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {availableActions.map((action) => (
                <Button
                  key={action}
                  variant={
                    action === 'cancel' || action === 'decline' || action === 'no-show'
                      ? 'danger'
                      : action === 'complete'
                      ? 'success'
                      : 'primary'
                  }
                  size="sm"
                  onClick={() => {
                    if (action === 'cancel') {
                      handleCancelPreview()
                    } else if (action === 'decline') {
                      setShowDeclineModal(true)
                    } else if (action === 'reschedule') {
                      setShowRescheduleModal(true)
                    } else if (action === 'complete') {
                      setShowCompleteConfirm(true)
                    } else {
                      handleAction(action)
                    }
                  }}
                  loading={actionLoading === action}
                  className="min-w-[100px]"
                >
                  {ACTION_LABELS[action] || action}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {showCancelPreview && refundPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" onClick={() => setShowCancelPreview(false)}>
          <Card className="w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <CardContent className="p-6 space-y-4">
              <h3 className="text-lg font-semibold text-slate-900">Cancel Booking</h3>
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-2">
                <p className="text-sm text-amber-800">
                  <strong>Refund Preview:</strong> {refundPreview.reason}
                </p>
                <p className="text-sm text-amber-800">
                  Refund: <strong>{formatCurrency(refundPreview.refundAmount)}</strong> ({refundPreview.refundPct}% of paid amount)
                </p>
              </div>
              <p className="text-sm text-slate-600">
                This action cannot be undone. The slot will be made available for other bookings.
              </p>
              <div className="flex gap-3 pt-2">
                <Button variant="outline" onClick={() => setShowCancelPreview(false)} className="flex-1">
                  Keep Booking
                </Button>
                <Button variant="danger" onClick={confirmCancel} loading={actionLoading === 'cancel'} className="flex-1">
                  Confirm Cancel
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {showDeclineModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" onClick={() => setShowDeclineModal(false)}>
          <Card className="w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <CardContent className="p-6 space-y-4">
              <h3 className="text-lg font-semibold text-slate-900">Decline Booking</h3>
               <p className="text-sm text-slate-600">
                 This will decline the booking request and refund the customer&apos;s deposit.
               </p>
              <Input
                label="Reason (optional)"
                placeholder="Enter reason for declining..."
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {}}
              />
              <div className="flex gap-3 pt-2">
                <Button variant="outline" onClick={() => setShowDeclineModal(false)} className="flex-1">
                  Cancel
                </Button>
                <Button variant="danger" onClick={() => handleAction('decline')} loading={actionLoading === 'decline'} className="flex-1">
                  Decline
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {showRescheduleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" onClick={() => setShowRescheduleModal(false)}>
          <Card className="w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <CardContent className="p-6 space-y-4">
              <h3 className="text-lg font-semibold text-slate-900">Reschedule Booking</h3>
              <p className="text-sm text-slate-600">
                Select a new time slot for this booking.
              </p>
              <Input
                label="New Date & Time"
                type="datetime-local"
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => {}}
              />
              <div className="flex gap-3 pt-2">
                <Button variant="outline" onClick={() => setShowRescheduleModal(false)} className="flex-1">
                  Cancel
                </Button>
                <Button variant="primary" onClick={() => handleAction('reschedule')} loading={actionLoading === 'reschedule'} className="flex-1">
                  Reschedule
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
      {showCompleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" onClick={() => setShowCompleteConfirm(false)}>
          <Card className="w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <CardContent className="p-6 space-y-4">
              <h3 className="text-lg font-semibold text-slate-900">Complete Booking</h3>
              <p className="text-sm text-slate-600">
                Mark this booking as completed? This finalizes the service and releases payment to the vendor.
              </p>
              <div className="flex gap-3 pt-2">
                <Button variant="outline" onClick={() => setShowCompleteConfirm(false)} className="flex-1">
                  Keep Open
                </Button>
                <Button variant="success" onClick={() => { setShowCompleteConfirm(false); handleAction('complete') }} loading={actionLoading === 'complete'} className="flex-1">
                  Confirm Complete
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </Card>
  )
}