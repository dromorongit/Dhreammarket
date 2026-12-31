'use client'

import { useState, useEffect } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { Card, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton } from '@/components/Skeleton'
import { formatPrice } from '@/lib/currency'
import Link from 'next/link'

interface Booking {
  id: string
  status: string
  startAt: string
  endAt: string
  servicePrice: number
  travelFee: number
  depositAmount: number
  balanceDue: number
  totalAmount: number
  currency: string
  bookingMode: string
  guestPhone: string | null
  customerAddress: string | null
  sourceProductId: string | null
  service: { id: string; title: string; slug: string; thumbnail: string | null; bookingMode: string }
  store: { id: string; name: string; slug: string; isVerified: boolean }
  customer: { id: string; email: string; profile: { firstName: string | null; lastName: string | null } } | null
  vendor: { id: string; email: string; profile: { firstName: string | null; lastName: string | null } }
  payments: Array<{ id: string; amount: number; status: string; type: string; paystackRef: string | null; paidAt: string | null }>
  slot: { id: string; startAt: string; endAt: string }
  policySnapshot: any
  cancelledAt: string | null
  completedAt: string | null
  dispute: { id: string; status: string; reason: string; vendorResponse: string | null; createdAt: string } | null
}

type View = 'detail' | 'cancel' | 'reschedule' | 'dispute' | 'review'

export default function BookingDetailPage() {
  const params = useParams()
  const router = useRouter()
  const bookingId = params!.id as string
  const [booking, setBooking] = useState<Booking | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<View>('detail')
  const [cancelReason, setCancelReason] = useState('')
  const [disputeReason, setDisputeReason] = useState('')
  const [disputeDescription, setDisputeDescription] = useState('')
  const [reviewRating, setReviewRating] = useState(5)
  const [reviewComment, setReviewComment] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [rescheduleSlots, setRescheduleSlots] = useState<Array<{ id: string; startAt: string; endAt: string; price: number }>>([])
  const [rescheduleLoading, setRescheduleLoading] = useState(false)
  const [rescheduleError, setRescheduleError] = useState<string | null>(null)
  const [selectedRescheduleSlot, setSelectedRescheduleSlot] = useState<string | null>(null)
  const [actionMessage, setActionMessage] = useState<string | null>(null)
  const [actionType, setActionType] = useState<'success' | 'error'>('success')
  const [cancelPreview, setCancelPreview] = useState<{ refundPct: number; refundAmount: number; reason: string } | null>(null)
  const [disputeWindow, setDisputeWindow] = useState<{ canOpenDispute: boolean; timeRemainingMs: number | null; windowHours: number } | null>(null)
  const [linkedProduct, setLinkedProduct] = useState<{ id: string; name: string; price: number; slug: string | null } | null>(null)

  const countdownMs = booking
    ? Math.max(0, new Date(booking.startAt).getTime() - Date.now())
    : 0

  useEffect(() => {
    fetchBooking()
  }, [bookingId])

  const fetchBooking = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/bookings/${bookingId}`)
      if (!res.ok) throw new Error('Booking not found')
      const data = await res.json()
      setBooking(data.booking)
      if (data.booking?.sourceProductId) {
        try {
          const pres = await fetch(`/api/products/${data.booking.sourceProductId}`)
          if (pres.ok) {
            const pdata = await pres.json()
            setLinkedProduct({
              id: pdata.product.id,
              name: pdata.product.name,
              price: pdata.product.price,
              slug: pdata.product.slug,
            })
          }
        } catch {
          // ignore
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load booking')
    } finally {
      setLoading(false)
    }
  }

  const statusVariant = (status: string): 'success' | 'warning' | 'danger' | 'default' | 'info' => {
    switch (status) {
      case 'CONFIRMED': return 'success'
      case 'PENDING': return 'warning'
      case 'RESCHEDULED': return 'info'
      case 'CANCELLED': return 'danger'
      case 'COMPLETED': return 'success'
      case 'NO_SHOW': return 'danger'
      case 'DISPUTED': return 'warning'
      case 'REFUNDED': return 'default'
      default: return 'default'
    }
  }

  const statusLabel = (status: string): string => {
    const labels: Record<string, string> = {
      PENDING: 'Pending',
      CONFIRMED: 'Confirmed',
      RESCHEDULED: 'Rescheduled',
      COMPLETED: 'Completed',
      CANCELLED: 'Cancelled',
      NO_SHOW: 'No Show',
      DISPUTED: 'Disputed',
      REFUNDED: 'Refunded',
    }
    return labels[status] || status
  }

  const canCancel = booking && ['PENDING', 'CONFIRMED', 'RESCHEDULED'].includes(booking.status) && new Date(booking.startAt) > new Date()
  const canReschedule = booking && ['CONFIRMED', 'RESCHEDULED'].includes(booking.status) && new Date(booking.startAt) > new Date()
  const canDispute = booking && ['COMPLETED', 'NO_SHOW'].includes(booking.status) && !booking.dispute
  const canReview = booking && booking.status === 'COMPLETED'

  const formatCountdown = (ms: number): string => {
    if (ms <= 0) return 'Started'
    const totalSecs = Math.floor(ms / 1000)
    const days = Math.floor(totalSecs / 86400)
    const hours = Math.floor((totalSecs % 86400) / 3600)
    const mins = Math.floor((totalSecs % 3600) / 60)
    const secs = totalSecs % 60
    if (days > 0) return `${days}d ${hours}h ${mins}m ${secs}s`
    if (hours > 0) return `${hours}h ${mins}m ${secs}s`
    if (mins > 0) return `${mins}m ${secs}s`
    return `${secs}s`
  }

  const handleCancel = async () => {
    setSubmitting(true)
    try {
      const res = await fetch(`/api/bookings/${bookingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', reason: cancelReason || 'Cancelled by customer' }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to cancel')
      setActionMessage('Booking cancelled successfully')
      setActionType('success')
      setView('detail')
      setTimeout(() => fetchBooking(), 500)
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Failed to cancel booking')
      setActionType('error')
    } finally {
      setSubmitting(false)
    }
  }

  const handleDispute = async () => {
    if (!disputeReason) return
    setSubmitting(true)
    try {
      const res = await fetch(`/api/bookings/${bookingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'dispute', reason: disputeReason, description: disputeDescription }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to open dispute')
      setActionMessage('Dispute opened successfully')
      setActionType('success')
      setView('detail')
      setTimeout(() => fetchBooking(), 500)
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Failed to open dispute')
      setActionType('error')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitReview = async () => {
    if (!booking) return
    setSubmitting(true)
    try {
      const res = await fetch(`/api/services/${booking.service.id}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating: reviewRating, comment: reviewComment.trim() }),
      })
      if (!res.ok) throw new Error('Failed to submit review')
      setActionMessage('Review submitted successfully')
      setActionType('success')
      setTimeout(() => fetchBooking(), 500)
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Failed to submit review')
      setActionType('error')
    } finally {
      setSubmitting(false)
    }
  }

  const fetchRescheduleSlots = async () => {
    if (!booking) return
    setRescheduleLoading(true)
    setRescheduleError(null)
    try {
      const from = new Date()
      const to = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
      const res = await fetch(`/api/booking-slots/availability?serviceId=${booking.service.id}&fromDate=${from.toISOString()}&toDate=${to.toISOString()}`)
      if (!res.ok) throw new Error('Failed to load slots')
      const data = await res.json()
      setRescheduleSlots((data.slots || []).filter((s: any) => s.isAvailable && new Date(s.startAt) > new Date()))
    } catch (err) {
      setRescheduleError(err instanceof Error ? err.message : 'Failed to load slots')
      setRescheduleSlots([])
    } finally {
      setRescheduleLoading(false)
    }
  }

  const openReschedule = () => {
    setView('reschedule')
    setSelectedRescheduleSlot(null)
    fetchRescheduleSlots()
  }

  const handleReschedule = async () => {
    if (!selectedRescheduleSlot || !booking) return
    setSubmitting(true)
    setRescheduleError(null)
    try {
      const res = await fetch(`/api/bookings/${bookingId}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reschedule', newSlotId: selectedRescheduleSlot }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to reschedule')
      setActionMessage('Booking rescheduled successfully')
      setActionType('success')
      setView('detail')
      setTimeout(() => fetchBooking(), 500)
    } catch (err) {
      setRescheduleError(err instanceof Error ? err.message : 'Failed to reschedule')
    } finally {
      setSubmitting(false)
    }
  }

  const fetchCancelPreview = async () => {
    if (!booking) return
    setSubmitting(true)
    setRescheduleError(null)
    try {
      const res = await fetch(`/api/bookings/${bookingId}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', reason: cancelReason || undefined, preview: true }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to preview cancellation')
      setCancelPreview(data.refundPreview ?? null)
    } catch (err) {
      setRescheduleError(err instanceof Error ? err.message : 'Failed to preview cancellation')
    } finally {
      setSubmitting(false)
    }
  }

  const fetchDisputeWindow = async () => {
    try {
      const res = await fetch(`/api/bookings/${bookingId}/dispute-status`)
      if (!res.ok) return
      const data = await res.json()
      setDisputeWindow({
        canOpenDispute: !!data.canOpenDispute,
        timeRemainingMs: data.timeRemainingMs ?? null,
        windowHours: data.windowHours ?? 48,
      })
    } catch {
      setDisputeWindow(null)
    }
  }

  const openDispute = () => {
    setView('dispute')
    fetchDisputeWindow()
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12">
        <Skeleton className="w-48 h-8" />
      </div>
    )
  }

  if (error || !booking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12 px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent>
            <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">{error || 'Booking not found'}</h2>
            <Button variant="primary" onClick={() => router.push('/bookings')}>
              Back to Bookings
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (actionMessage) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12">
        <Card className="max-w-md w-full text-center">
          <CardContent className="py-12">
            <div className={`w-16 h-16 rounded-full mx-auto mb-4 flex items-center justify-center ${
              actionType === 'success' ? 'bg-emerald-100' : 'bg-rose-100'
            }`}>
              <svg className={`w-8 h-8 ${actionType === 'success' ? 'text-emerald-600' : 'text-rose-600'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                {actionType === 'success'
                  ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />}
              </svg>
            </div>
            <h2 className="text-lg font-bold text-[#0F1F3D] mb-2">{actionMessage}</h2>
            <Button variant="primary" onClick={() => { setActionMessage(null); router.push(`/bookings/${bookingId}`) }}>
              Back to Booking
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const paidDeposit = booking.payments.find((p) => p.type === 'DEPOSIT' && p.status === 'PAID')
  const balanceUnpaid = booking.balanceDue > 0 && !paidDeposit

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-[#0F1F3D]">Booking Details</h1>
            <p className="text-slate-600">Booking #{booking.id.slice(-8)}</p>
          </div>
          <Link href="/bookings">
            <Button variant="outline" size="sm">Back to Bookings</Button>
          </Link>
        </div>

        <Card variant="elevated" className="mb-6">
          <CardContent className="p-6">
            <div className="flex items-center gap-3 mb-4">
              {booking.service.thumbnail ? (
                <div className="w-10 h-10 rounded-xl overflow-hidden bg-slate-100 flex-shrink-0">
                  <img src={booking.service.thumbnail} alt={booking.service.title} className="object-cover w-full h-full" />
                </div>
              ) : (
                <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center flex-shrink-0">
                  <span className="text-slate-400 text-xs">{booking.service.title.charAt(0)}</span>
                </div>
              )}
              <div>
                <div className="text-sm font-semibold text-[#0F1F3D]">{booking.service.title}</div>
                <div className="flex items-center gap-1 text-xs text-slate-500">
                  <span>{booking.store.name}</span>
                  {booking.store.isVerified && <span className="text-sky-500">✓ Verified</span>}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
              <div className="bg-slate-50 rounded-xl p-3">
                <div className="text-xs text-slate-500">Status</div>
                <Badge variant={statusVariant(booking.status)} className="mt-1">
                  {statusLabel(booking.status)}
                </Badge>
              </div>
              <div className="bg-slate-50 rounded-xl p-3">
                <div className="text-xs text-slate-500">Date</div>
                <div className="mt-1 font-medium">{new Date(booking.startAt).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Accra' })}</div>
              </div>
              <div className="bg-slate-50 rounded-xl p-3">
                <div className="text-xs text-slate-500">Time</div>
                <div className="mt-1 font-medium">{new Date(booking.startAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Accra' })}</div>
              </div>
              <div className="bg-slate-50 rounded-xl p-3">
                <div className="text-xs text-slate-500">Total</div>
                <div className="mt-1 font-medium">{formatPrice(booking.totalAmount)}</div>
              </div>
            </div>

            {canCancel && (
              <div className="bg-amber-50 border border-amber-100 rounded-xl p-4 mb-6">
                <div className="flex items-center gap-2 mb-2">
                  <svg className="w-4 h-4 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  <span className="text-sm font-medium text-amber-800">Booking starts in {formatCountdown(countdownMs)}</span>
                </div>
                <p className="text-sm text-amber-700">You can still cancel or reschedule this booking before it starts.</p>
              </div>
            )}

            <div className="bg-white rounded-xl p-4 border border-slate-200 mb-6">
              <h3 className="text-sm font-semibold text-slate-700 mb-3">Payment Breakdown</h3>
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <div>
                  <dt className="text-slate-500 text-xs">Service Price</dt>
                  <dd className="text-slate-900 font-medium">{formatPrice(booking.servicePrice)}</dd>
                </div>
                {booking.travelFee > 0 && (
                  <>
                    <dt className="text-slate-500 text-xs">Travel Fee</dt>
                    <dd className="text-slate-900 font-medium">{formatPrice(booking.travelFee)}</dd>
                  </>
                )}
                {booking.customerAddress && (
                  <>
                    <div className="col-span-2">
                      <dt className="text-slate-500 text-xs">Service Address</dt>
                      <dd className="text-slate-900 font-medium">{booking.customerAddress}</dd>
                    </div>
                  </>
                )}
                <div>
                  <dt className="text-slate-500 text-xs">Deposit Paid</dt>
                  <dd className={`text-slate-900 font-medium ${paidDeposit ? 'text-emerald-600' : 'text-slate-500'}`}>
                    {formatPrice(booking.depositAmount)} {paidDeposit ? '✓' : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 text-xs">Balance Due on Day</dt>
                  <dd className="text-slate-900 font-medium">{formatPrice(booking.balanceDue)}</dd>
                </div>
              </dl>
            </div>

            {booking.status === 'CONFIRMED' && linkedProduct && booking.sourceProductId ? (
              <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 mb-6 flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-blue-100 flex items-center justify-center flex-shrink-0">
                  <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 002 2v12a2 2 0 002 2z" />
                  </svg>
                </div>
                <div className="flex-1">
                  <div className="text-sm font-semibold text-blue-900">Need the product?</div>
                  <div className="text-xs text-blue-700">
                    You booked a service — complete your purchase of{' '}
                    <span className="font-medium">{linkedProduct.name}</span>{' '}
                    ({formatPrice(linkedProduct.price)}).
                  </div>
                </div>
                <Link href={`/marketplace/product/${linkedProduct.slug ?? linkedProduct.id}`} className="text-sm text-blue-600 hover:underline font-medium whitespace-nowrap">
                  View Product
                </Link>
              </div>
            ) : null}

            <div className="flex gap-2">
              {canCancel && (
                <Button variant="outline" onClick={() => setView('cancel')}>
                  Cancel Booking
                </Button>
              )}
              {canReschedule && (
                <Button variant="outline" onClick={openReschedule}>
                  Reschedule
                </Button>
              )}
              {canDispute && (
                <Button variant="outline" onClick={openDispute}>
                  Report a Problem
                </Button>
              )}
              {canReview && (
                <Button onClick={() => setView('review')}>
                  Leave a Review
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        {view === 'cancel' && (
          <Card variant="elevated" className="mb-6">
            <CardContent className="p-6">
              <h2 className="text-lg font-bold text-[#0F1F3D] mb-4">Cancel Booking</h2>
              <p className="text-sm text-slate-600 mb-4">
                Cancelling may result in a partial or full refund depending on how close to the appointment you cancel.
              </p>
              <div className="mb-4">
                <label className="block text-sm font-medium text-slate-700 mb-2">Reason (optional)</label>
                <textarea
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  rows={3}
                  className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-900 focus:outline-none focus:ring-2 focus:ring-royal-blue/50"
                  placeholder="Why are you cancelling?"
                />
              </div>
              {cancelPreview && (
                <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <p className="text-sm font-medium text-emerald-900">
                    Refund: {formatPrice(cancelPreview.refundAmount)} ({cancelPreview.refundPct}% of paid amount)
                  </p>
                  <p className="mt-1 text-xs text-emerald-800">{cancelPreview.reason}</p>
                </div>
              )}
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setView('detail')}>
                  Keep Booking
                </Button>
                <Button variant="outline" onClick={fetchCancelPreview} disabled={submitting}>
                  {submitting ? 'Checking...' : 'Show Refund Preview'}
                </Button>
                <Button variant="danger" onClick={handleCancel} disabled={submitting}>
                  {submitting ? 'Cancelling...' : 'Cancel Booking'}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {view === 'dispute' && (
          <Card variant="elevated" className="mb-6">
            <CardContent className="p-6">
              <h2 className="text-lg font-bold text-[#0F1F3D] mb-4">Report a Problem</h2>
              <p className="text-sm text-slate-600 mb-4">
                Disputes must be opened within the dispute window after the service is completed.
              </p>
              {disputeWindow && (
                <div className={`mb-4 rounded-xl p-4 text-sm ${disputeWindow.canOpenDispute ? 'bg-amber-50 border border-amber-200 text-amber-900' : 'bg-slate-50 border border-slate-200 text-slate-700'}`}>
                  {disputeWindow.canOpenDispute ? (
                    <>
                      <span className="font-medium">Dispute window open.</span>{' '}
                      Time remaining:{' '}
                      <span className="font-medium">
                        {disputeWindow.timeRemainingMs !== null
                          ? `${Math.ceil(disputeWindow.timeRemainingMs / 3600000)}h ${Math.ceil((disputeWindow.timeRemainingMs % 3600000) / 60000)}m`
                          : `${disputeWindow.windowHours}h`}
                      </span>
                    </>
                  ) : (
                    <>The dispute window has closed. Please contact support if you need help.</>
                  )}
                </div>
              )}
              {!disputeWindow?.canOpenDispute && (
                <p className="mb-4 text-sm text-rose-600">
                  You can no longer open a dispute for this booking.
                </p>
              )}
              <div className="mb-4">
                <label className="block text-sm font-medium text-slate-700 mb-2">Reason</label>
                <select
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-900 focus:outline-none focus:ring-2 focus:ring-royal-blue/50"
                >
                  <option value="">Select a reason</option>
                  <option value="SERVICE_NOT_DELIVERED">Service Not Delivered</option>
                  <option value="POOR_QUALITY">Poor Quality</option>
                  <option value="VENDOR_NO_SHOW">Vendor No-Show</option>
                  <option value="WRONG_CHARGE">Wrong Charge</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>
              <div className="mb-4">
                <label className="block text-sm font-medium text-slate-700 mb-2">Description</label>
                <textarea
                  value={disputeDescription}
                  onChange={(e) => setDisputeDescription(e.target.value)}
                  rows={3}
                  className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-900 focus:outline-none focus:ring-2 focus:ring-royal-blue/50"
                  placeholder="Describe the issue..."
                />
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setView('detail')}>
                  Back
                </Button>
                <Button onClick={handleDispute} disabled={submitting || !disputeReason}>
                  {submitting ? 'Submitting...' : 'Open Dispute'}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {view === 'review' && (
          <Card variant="elevated" className="mb-6">
            <CardContent className="p-6">
              <h2 className="text-lg font-bold text-[#0F1F3D] mb-4">Leave a Review</h2>
              <div className="mb-4">
                <label className="block text-sm font-medium text-slate-700 mb-2">Rating</label>
                <div className="flex gap-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setReviewRating(star)}
                      className={`w-8 h-8 rounded-lg flex items-center justify-center text-2xl transition-colors ${
                        star <= reviewRating ? 'text-premium-gold bg-amber-50' : 'text-slate-300 hover:text-premium-gold'
                      }`}
                    >
                      ★
                    </button>
                  ))}
                </div>
              </div>
              <div className="mb-4">
                <label className="block text-sm font-medium text-slate-700 mb-2">Comment</label>
                <textarea
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  rows={4}
                  className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-900 focus:outline-none focus:ring-2 focus:ring-royal-blue/50"
                  placeholder="Share your experience..."
                />
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setView('detail')}>
                  Cancel
                </Button>
                <Button onClick={handleSubmitReview} disabled={submitting || !reviewComment.trim()}>
                  {submitting ? 'Submitting...' : 'Submit Review'}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {view === 'reschedule' && (
          <Card variant="elevated" className="mb-6">
            <CardContent className="p-6">
              <h2 className="text-lg font-bold text-[#0F1F3D] mb-4">Reschedule Booking</h2>
              <p className="text-sm text-slate-600 mb-4">
                Select a new time slot. Rescheduling carries your deposit over to the new appointment.
              </p>
              {rescheduleLoading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {[...Array(6)].map((_, i) => (
                    <Skeleton key={i} className="h-16 rounded-lg" />
                  ))}
                </div>
              ) : rescheduleSlots.length === 0 ? (
                <EmptyState
                  icon={<span className="text-slate-400">📅</span>}
                  title="No available slots"
                  description="There are no open slots in the next 14 days. Try again later or contact support."
                />
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {rescheduleSlots.map((slot) => (
                    <button
                      key={slot.id}
                      onClick={() => setSelectedRescheduleSlot(slot.id)}
                      className={`flex flex-col items-center justify-between h-20 rounded-xl border p-2 text-center transition-all ${
                        selectedRescheduleSlot === slot.id
                          ? 'bg-royal-blue text-white border-royal-blue shadow-sm'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <span className="font-medium text-sm">
                        {new Date(slot.startAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Accra' })}
                      </span>
                      <span className="text-[10px]">
                        {new Date(slot.startAt).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Accra' })}
                      </span>
                      <span className="text-[10px] font-semibold">{formatPrice(slot.price)}</span>
                    </button>
                  ))}
                </div>
              )}
              {rescheduleError && <p className="mt-3 text-sm text-rose-600">{rescheduleError}</p>}
              <div className="flex gap-2 mt-4">
                <Button variant="outline" onClick={() => setView('detail')} className="flex-1">
                  Back
                </Button>
                <Button onClick={handleReschedule} disabled={!selectedRescheduleSlot || submitting} className="flex-1">
                  {submitting ? 'Rescheduling...' : 'Confirm Reschedule'}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
    )
  }
