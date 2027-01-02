'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { Card, CardContent, CardHeader } from '@/components/Card'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Input } from '@/components/Input'
import { Textarea } from '@/components/Textarea'
import { formatCurrency } from '@/lib/currency'
import { Skeleton } from '@/components/Skeleton'
import { useTimezone } from '@/hooks/useTimezone'

interface BookingDetail {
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
  guestEmail: string | null
  checkedInAt: string | null
  cancelledAt: string | null
  completedAt: string | null
  noShowAt: string | null
  rescheduledAt: string | null
  cancellationReason: string | null
  policySnapshot: Record<string, unknown> | null
  service: {
    id: string
    title: string
    slug: string
    thumbnail: string | null
    startingPrice: number
    bookingMode?: string
  }
  customer: {
    id: string
    email: string
    profile: { firstName: string | null; lastName: string | null; avatar: string | null; phone: string | null } | null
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
    type: string
  }>
  statusHistory: Array<{
    id: string
    status: string
    notes: string | null
    metadata: Record<string, unknown> | null
    createdAt: string
    changer: {
      id: string
      profile: { firstName: string | null; lastName: string | null } | null
    }
    actorType: string
  }>
  dispute: {
    id: string
    reason: string
    description: string | null
    status: string
    customerClaim: string | null
    vendorResponse: string | null
    createdAt: string
    resolvedAt: string | null
    evidence: Array<{ id: string; url: string; uploadedById: string }>
  } | null
  allowedActions: string[]
}

const BOOKING_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  CONFIRMED: 'Confirmed',
  RESCHEDULED: 'Rescheduled',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
  NO_SHOW: 'No Show',
  DISPUTED: 'Disputed',
  REFUNDED: 'Refunded',
}

const BOOKING_SOURCE_LABELS: Record<string, string> = {
  ONLINE: 'Online',
  WALK_IN: 'Walk-in',
  WHATSAPP: 'WhatsApp',
}

const STATUS_VARIANTS: Record<string, 'default' | 'success' | 'warning' | 'danger' | 'info'> = {
  PENDING: 'warning',
  CONFIRMED: 'info',
  RESCHEDULED: 'info',
  CANCELLED: 'danger',
  COMPLETED: 'success',
  NO_SHOW: 'danger',
  DISPUTED: 'warning',
  REFUNDED: 'default',
}

const SOURCE_VARIANTS: Record<string, 'default' | 'success' | 'warning' | 'danger' | 'info'> = {
  ONLINE: 'info',
  WALK_IN: 'success',
  WHATSAPP: 'default',
}

const DISPUTE_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Open',
  UNDER_REVIEW: 'Under Review',
  RESOLVED: 'Resolved',
  REJECTED: 'Rejected',
}

const DISPUTE_REASON_LABELS: Record<string, string> = {
  SERVICE_NOT_DELIVERED: 'Service Not Delivered',
  POOR_QUALITY: 'Poor Quality',
  VENDOR_NO_SHOW: 'Vendor No-Show',
  WRONG_CHARGE: 'Wrong Charge',
  OTHER: 'Other',
}

export default function VendorBookingDetailPage({ bookingId }: { bookingId: string }) {
  const [booking, setBooking] = useState<BookingDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [activeTab, setActiveTab] = useState<'details' | 'timeline' | 'payments' | 'dispute'>('details')
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [showCancelPreview, setShowCancelPreview] = useState(false)
  const [showRescheduleModal, setShowRescheduleModal] = useState(false)
  const [showDeclineModal, setShowDeclineModal] = useState(false)
  const [showDisputeResponse, setShowDisputeResponse] = useState(false)
  const [disputeResponse, setDisputeResponse] = useState('')
  const [refundPreview, setRefundPreview] = useState<{
    refundPct: number
    refundAmount: number
    reason: string
  } | null>(null)
  const [showConfirm, setShowConfirm] = useState(false)
  const [confirmAction, setConfirmAction] = useState<'check-in' | 'complete' | null>(null)
  const [apiError, setApiError] = useState('')
  const { formatDate, formatTime, formatDateTime } = useTimezone()

  useEffect(() => {
    fetchBooking()
  }, [bookingId])

  const fetchBooking = async () => {
    try {
      setLoading(true)
      setError('')
      const res = await fetch(`/api/bookings/${bookingId}`)
      if (res.ok) {
        const data = await res.json()
        setBooking({ ...data.booking, allowedActions: Array.isArray(data.allowedActions) ? data.allowedActions : [] })
      } else {
        setError('Failed to load booking')
      }
    } catch (err) {
      console.error('Error fetching booking:', err)
      setError('An error occurred while loading booking')
    } finally {
      setLoading(false)
    }
  }

  const handleAction = async (action: string, reason?: string) => {
    setActionLoading(action)
    try {
      const body: Record<string, unknown> = { action }
      if (reason) body.reason = reason

      const res = await fetch(`/api/bookings/${bookingId}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      if (res.ok) {
        fetchBooking()
      } else {
        const data = await res.json()
        setApiError(data.error || `Failed to ${action}`)
      }
    } catch (err) {
      console.error(`Error ${action}:`, err)
      setApiError('An error occurred')
    } finally {
      setActionLoading(null)
    }
  }

  const handleConfirm = async () => {
    const action = confirmAction
    setShowConfirm(false)
    setConfirmAction(null)
    if (action) await handleAction(action)
  }

  const handleCancelPreview = async () => {
    try {
      const res = await fetch(`/api/bookings/${bookingId}/transition`, {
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

  const handleDisputeResponse = async () => {
    if (!disputeResponse.trim()) return
    setActionLoading('respond')
    try {
      const res = await fetch(`/api/bookings/${bookingId}/dispute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response: disputeResponse.trim() }),
      })
      if (res.ok) {
        fetchBooking()
        setShowDisputeResponse(false)
        setDisputeResponse('')
      } else {
        const data = await res.json()
        alert(data.error || 'Failed to respond to dispute')
      }
    } catch (err) {
      console.error('Error responding to dispute:', err)
      alert('An error occurred')
    } finally {
      setActionLoading(null)
    }
  }

  if (loading) {
    return (
      <main className="min-h-screen bg-slate-50 py-12">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <Skeleton className="h-8 w-1/3 mb-4" />
          <Skeleton className="h-4 w-1/2 mb-8" />
          <Skeleton className="h-64 w-full mb-4" />
          <Skeleton className="h-64 w-full mb-4" />
          <Skeleton className="h-64 w-full mb-4" />
        </div>
      </main>
    )
  }

  if (error || !booking) {
    return (
      <main className="min-h-screen bg-slate-50 py-12">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <p className="text-slate-500">{error || 'Booking not found'}</p>
          <Link href="/dashboard/vendor/bookings" className="text-royal-blue hover:underline mt-4 inline-block">
            Back to bookings
          </Link>
        </div>
      </main>
    )
  }

  const startAt = new Date(booking.startAt)
  const endAt = new Date(booking.endAt)
  const now = new Date()

  const customerName = booking.customer?.profile
    ? `${booking.customer.profile.firstName} ${booking.customer.profile.lastName}`.trim()
    : null
  const displayName = customerName || booking.guestName || 'Guest'
  const displayPhone = booking.customer?.profile?.phone || booking.guestPhone || 'N/A'
  const displayEmail = booking.customer?.email || booking.guestEmail || 'N/A'

  const paidAmount = booking.payments
    .filter(p => p.status === 'PAID')
    .reduce((sum, p) => sum + p.amount, 0)

  const balanceDue = Math.max(0, booking.totalAmount - paidAmount)

  const isPast = endAt < now
  const isCurrent = startAt <= now && endAt >= now
  const isFuture = startAt > now

  const allowedActions = booking.allowedActions

  const canCheckIn = allowedActions.includes('check-in')
  const canComplete =
    allowedActions.includes('complete') &&
    !booking.completedAt &&
    (booking.source !== 'ONLINE' || !!booking.checkedInAt)

  return (
    <main className="min-h-screen bg-slate-50 py-12">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        <Link href="/dashboard/vendor/bookings" className="text-royal-blue hover:underline text-sm mb-4 inline-block">
          ← Back to bookings
        </Link>

        <div className="flex items-start justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">{booking.service.title}</h1>
            <p className="text-slate-500 mt-1">{displayName}</p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={STATUS_VARIANTS[booking.status] || 'default'} size="lg">
              {BOOKING_STATUS_LABELS[booking.status] || booking.status}
            </Badge>
            <Badge variant={SOURCE_VARIANTS[booking.source] || 'default'} size="lg" className="bg-slate-100 text-slate-700 border-slate-200">
              {BOOKING_SOURCE_LABELS[booking.source] || booking.source}
            </Badge>
          </div>
        </div>

        <div className="flex gap-2 mb-6 border-b border-slate-200">
          {(['details', 'timeline', 'payments', 'dispute'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
                activeTab === tab
                  ? 'border-royal-blue text-royal-blue'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
            >
              {tab.charAt(0).toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </div>

        {activeTab === 'details' && (
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <h2 className="text-lg font-semibold text-slate-900">Booking Details</h2>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <span className="text-slate-500 text-sm">Date & Time</span>
                    <p className="font-medium mt-1">
                      {formatDate(startAt)} · {formatTime(startAt)} – {formatTime(endAt)}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500 text-sm">Duration</span>
                    <p className="font-medium mt-1">
                      {Math.round((endAt.getTime() - startAt.getTime()) / (1000 * 60))} minutes
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500 text-sm">Guests</span>
                    <p className="font-medium mt-1">{booking.quantity}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 text-sm">Service Price</span>
                    <p className="font-medium mt-1">{formatCurrency(booking.servicePrice)}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 text-sm">Total Amount</span>
                    <p className="font-medium text-lg text-royal-blue mt-1">{formatCurrency(booking.totalAmount)}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 text-sm">Deposit</span>
                    <p className="font-medium mt-1">{formatCurrency(booking.depositAmount)}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 text-sm">Paid</span>
                    <p className="font-medium text-emerald-600 mt-1">{formatCurrency(paidAmount)}</p>
                  </div>
                  <div>
                    <span className="text-slate-500 text-sm">Balance Due</span>
                    <p className="font-medium text-amber-600 mt-1">{formatCurrency(balanceDue)}</p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <h2 className="text-lg font-semibold text-slate-900">Customer / Guest</h2>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center gap-4">
                  <div className="relative w-16 h-16 bg-slate-100 rounded-full overflow-hidden flex items-center justify-center flex-shrink-0">
                    {booking.customer?.profile?.avatar ? (
                      <img src={booking.customer.profile.avatar} alt={displayName} className="object-cover w-full h-full" />
                    ) : (
                      <span className="text-2xl font-semibold text-slate-400">
                        {displayName.charAt(0).toUpperCase()}
                      </span>
                    )}
                  </div>
                  <div>
                    <h3 className="font-semibold text-slate-900">{displayName}</h3>
                    <p className="text-sm text-slate-500">{displayEmail}</p>
                    <p className="text-sm text-slate-500">{displayPhone}</p>
                  </div>
                </div>

                {booking.customer && (
                  <Link
                    href={`/dashboard/vendor/customers/${booking.customer.id}`}
                    className="text-royal-blue hover:underline text-sm inline-block mt-2"
                  >
                    View Customer Profile
                  </Link>
                )}
              </CardContent>
            </Card>

            {booking.policySnapshot && (
              <Card>
                <CardHeader>
                  <h2 className="text-lg font-semibold text-slate-900">Policy Snapshot</h2>
                </CardHeader>
                <CardContent>
                  <pre className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-sm text-slate-700 overflow-x-auto">
                    {JSON.stringify(booking.policySnapshot, null, 2)}
                  </pre>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold text-slate-900">Actions</h2>
                </div>
              </CardHeader>
              <CardContent>
                {allowedActions.length === 0 ? (
                  <p className="text-slate-500">No actions available for this booking status.</p>
                ) : (
                  <>
                    {apiError && (
                      <div className="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-xl text-sm mb-3">
                        {apiError}
                      </div>
                    )}
                    <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3">
                      {canCheckIn && (
                        <Button
                          key="check-in"
                          variant="primary"
                          onClick={() => {
                            setApiError('')
                            setConfirmAction('check-in')
                            setShowConfirm(true)
                          }}
                          loading={actionLoading === 'check-in'}
                          disabled={actionLoading !== null && actionLoading !== 'check-in'}
                          className="w-full sm:w-auto sm:min-w-[120px]"
                        >
                          Check in
                        </Button>
                      )}
                      {canComplete && (
                        <Button
                          key="complete"
                          variant="success"
                          onClick={() => {
                            setApiError('')
                            setConfirmAction('complete')
                            setShowConfirm(true)
                          }}
                          loading={actionLoading === 'complete'}
                          disabled={actionLoading !== null && actionLoading !== 'complete'}
                          className="w-full sm:w-auto sm:min-w-[120px]"
                        >
                          Complete
                        </Button>
                      )}
                      {allowedActions.map((action) => {
                        if (action === 'check-in' || action === 'complete') return null
                        return (
                          <Button
                            key={action}
                            variant={
                              action === 'cancel' || action === 'decline' || action === 'no-show'
                                ? 'danger'
                                : 'primary'
                            }
                            onClick={() => {
                              if (action === 'cancel') {
                                handleCancelPreview()
                              } else if (action === 'decline') {
                                setShowDeclineModal(true)
                              } else if (action === 'reschedule') {
                                setShowRescheduleModal(true)
                              } else {
                                handleAction(action)
                              }
                            }}
                            loading={actionLoading === action}
                            disabled={actionLoading !== null && actionLoading !== action}
                            className="w-full sm:w-auto sm:min-w-[120px]"
                          >
                            {action.charAt(0).toUpperCase() + action.slice(1)}
                          </Button>
                        )
                      })}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {activeTab === 'timeline' && (
          <Card>
            <CardContent className="p-6">
              <div className="relative">
                <div className="absolute left-4 top-0 bottom-0 w-0.5 bg-slate-200" />
                <div className="space-y-6">
                  {booking.statusHistory.map((entry, index) => {
                    const isLast = index === booking.statusHistory.length - 1
                    return (
                      <div key={entry.id} className="relative flex gap-4">
                        <div className="relative z-10 flex-shrink-0">
                          <div className="w-8 h-8 rounded-full flex items-center justify-center border-2 border-white bg-royal-blue/10">
                            <div className="w-2 h-2 bg-royal-blue rounded-full" />
                          </div>
                        </div>
                        <div className="flex-1 pb-2">
                          <div className="flex items-center gap-2 mb-1">
                            <span className="font-medium text-slate-900 text-sm">
                              {BOOKING_STATUS_LABELS[entry.status] || entry.status}
                            </span>
                            <span className="text-xs text-slate-400">
                              {formatDateTime(entry.createdAt)}
                            </span>
                          </div>
                          {entry.notes && (
                            <p className="text-sm text-slate-600 mb-1">{entry.notes}</p>
                          )}
                          <p className="text-xs text-slate-400">
                            by {entry.changer.profile?.firstName} {entry.changer.profile?.lastName} ({entry.actorType})
                          </p>
                          {entry.metadata && Object.keys(entry.metadata).length > 0 && (
                            <pre className="mt-2 text-xs text-slate-500 bg-slate-50 p-2 rounded overflow-x-auto">
                              {JSON.stringify(entry.metadata, null, 2)}
                            </pre>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {activeTab === 'payments' && (
          <Card>
            <CardHeader>
              <h2 className="text-lg font-semibold text-slate-900">Payments</h2>
            </CardHeader>
            <CardContent>
              {booking.payments.length === 0 ? (
                <p className="text-slate-500">No payments recorded.</p>
              ) : (
                <div className="space-y-3">
                  {booking.payments.map((payment) => (
                    <div key={payment.id} className="flex items-center justify-between border border-slate-200 rounded-xl p-4">
                      <div className="flex items-center gap-4">
                        <div className="flex-1 min-w-0">
                          <p className="font-medium text-slate-900">{payment.type}</p>
                          <p className="text-sm text-slate-500">{payment.reference}</p>
                        </div>
                        <div className="text-right">
                          <p className="font-medium text-slate-900">{formatCurrency(payment.amount)}</p>
                          <Badge
                            variant={
                              payment.status === 'PAID' ? 'success' :
                              payment.status === 'PENDING' ? 'warning' :
                              payment.status === 'REFUNDED' ? 'info' : 'danger'
                            }
                            size="sm"
                          >
                            {payment.status}
                          </Badge>
                        </div>
                      </div>
                      <div className="text-sm text-slate-500">
                        {payment.method ? `Via ${payment.method}` : 'Paystack'}
                        {payment.paidAt && ` · {formatDateTime(payment.paidAt)}`}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {activeTab === 'dispute' && (
          <Card>
            <CardHeader>
              <h2 className="text-lg font-semibold text-slate-900">Dispute</h2>
            </CardHeader>
            <CardContent className="space-y-6">
              {booking.dispute ? (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <span className="text-slate-500 text-sm">Status</span>
                      <p className="font-medium mt-1">
                        <Badge
                          variant={
                            booking.dispute.status === 'OPEN' ? 'warning' :
                            booking.dispute.status === 'UNDER_REVIEW' ? 'info' :
                            booking.dispute.status === 'RESOLVED' ? 'success' : 'danger'
                          }
                          size="md"
                        >
                          {DISPUTE_STATUS_LABELS[booking.dispute.status] || booking.dispute.status}
                        </Badge>
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500 text-sm">Reason</span>
                      <p className="font-medium mt-1">
                        {DISPUTE_REASON_LABELS[booking.dispute.reason] || booking.dispute.reason}
                      </p>
                    </div>
                    <div className="sm:col-span-2">
                      <span className="text-slate-500 text-sm">Description</span>
                      <p className="font-medium mt-1 whitespace-pre-wrap">{booking.dispute.description || 'No description provided'}</p>
                    </div>
                    {booking.dispute.customerClaim && (
                      <div className="sm:col-span-2">
                        <span className="text-slate-500 text-sm">Customer Claim</span>
                        <p className="font-medium mt-1 whitespace-pre-wrap">{booking.dispute.customerClaim}</p>
                      </div>
                    )}
                    {booking.dispute.vendorResponse && (
                      <div className="sm:col-span-2">
                        <span className="text-slate-500 text-sm">Vendor Response</span>
                        <p className="font-medium mt-1 whitespace-pre-wrap">{booking.dispute.vendorResponse}</p>
                      </div>
                    )}
                  </div>

                  {booking.dispute.evidence.length > 0 && (
                    <div>
                      <h4 className="font-medium text-slate-900 mb-3">Evidence</h4>
                      <div className="flex gap-3 overflow-x-auto">
                        {booking.dispute.evidence.map((ev) => (
                          <a key={ev.id} href={ev.url} target="_blank" rel="noopener noreferrer" className="flex-shrink-0 w-24 h-24 rounded-xl overflow-hidden border border-slate-200">
                            <img src={ev.url} alt="Evidence" className="w-full h-full object-cover" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {booking.dispute.status === 'OPEN' && !booking.dispute.vendorResponse && (
                    <div className="border-t border-slate-200 pt-6">
                      <h4 className="font-medium text-slate-900 mb-3">Respond to Dispute</h4>
                      <Textarea
                        label="Your Response"
                        value={disputeResponse}
                        onChange={(e) => setDisputeResponse(e.target.value)}
                        placeholder="Enter your response to the dispute..."
                        rows={4}
                      />
                      <Button
                        variant="primary"
                        onClick={handleDisputeResponse}
                        loading={actionLoading === 'respond'}
                        className="mt-3"
                      >
                        Submit Response
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-center py-12">
                  <svg className="w-16 h-16 mx-auto text-slate-300 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                  </svg>
                  <p className="text-slate-500 text-lg">No dispute on this booking</p>
                </div>
              )}
            </CardContent>
          </Card>
        )}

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
                  onChange={(e) => {}}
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
                  onChange={(e) => {}}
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

        {showConfirm && confirmAction && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6" onClick={() => setShowConfirm(false)}>
            <div className="absolute inset-0 bg-black/60" aria-hidden="true" />
            <Card className="w-full max-w-md bg-white" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
              <CardContent className="p-6 space-y-4">
                <h2 className="text-lg font-semibold text-deep-navy">
                  Confirm {confirmAction === 'check-in' ? 'Check in' : 'Complete'}
                </h2>
                <p className="text-slate-600">
                  {confirmAction === 'check-in'
                    ? 'Mark this booking as checked in so the service can begin.'
                    : 'Mark this booking as completed. This cannot be undone.'}
                </p>
                {apiError && (
                  <div className="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-xl text-sm">
                    {apiError}
                  </div>
                )}
                <div className="flex gap-3 justify-end">
                  <Button variant="outline" onClick={() => setShowConfirm(false)} disabled={actionLoading !== null}>
                    Cancel
                  </Button>
                  <Button
                    onClick={handleConfirm}
                    loading={actionLoading === confirmAction}
                    disabled={actionLoading !== null && actionLoading !== confirmAction}
                  >
                    {actionLoading === confirmAction
                      ? 'Working...'
                      : `Confirm ${confirmAction === 'check-in' ? 'Check in' : 'Complete'}`}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </main>
  )
}