'use client'

import { useState, useEffect, useRef } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { Card, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Skeleton } from '@/components/Skeleton'
import { formatPrice } from '@/lib/currency'

type Status = 'IDLE' | 'POLLING' | 'PAID' | 'FAILED' | 'NO_PAYMENT' | 'REVIEW' | 'UNKNOWN'

const MAX_POLL_TIME_MS = 90 * 1000
const DEFAULT_POLL_INTERVAL_MS = 3000
const MAX_RETRY_AFTER_MS = 30 * 1000

const FAILED_STATUSES = new Set(['FAILED', 'ABANDONED', 'CANCELLED'])

export default function BookingPaymentReturnPage() {
  const params = useParams()
  const router = useRouter()
  const searchParams = useSearchParams()
  const bookingId = params!.id as string
  const reference = searchParams?.get('reference') ?? searchParams?.get('trxref')
  const [status, setStatus] = useState<Status>('IDLE')
  const [bookingStatus, setBookingStatus] = useState<string | null>(null)
  const [amount, setAmount] = useState<string | null>(null)
  const [paidAt, setPaidAt] = useState<string | null>(null)
  const [serviceId, setServiceId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [restart, setRestart] = useState(0)
  const startTime = useRef<number>(Date.now())
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    startTime.current = Date.now()
    timerRef.current = null

    const clearTimer = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }

    const schedulePoll = (delayMs: number) => {
      clearTimer()
      timerRef.current = setTimeout(poll, delayMs)
    }

    const poll = async () => {
      if (Date.now() - startTime.current > MAX_POLL_TIME_MS) {
        setStatus('UNKNOWN')
        setError("We couldn't confirm your payment yet. Don't pay again. Check your bookings.")
        return
      }

      setStatus('POLLING')

      try {
        const qs = reference ? `?reference=${encodeURIComponent(reference)}` : ''
        const res = await fetch(`/api/bookings/${bookingId}/payment-status${qs}`)

        if (!res.ok) {
          const retryAfter = res.headers.get('Retry-After')
          const delayMs = retryAfter
            ? Math.min(parseInt(retryAfter, 10) * 1000, MAX_RETRY_AFTER_MS)
            : DEFAULT_POLL_INTERVAL_MS
          schedulePoll(delayMs)
          return
        }

        const data = await res.json()
        if (data.serviceId) setServiceId(data.serviceId)
        if (data.amount !== undefined) setAmount(data.amount ?? null)
        if (data.status === 'PAID') {
          setStatus('PAID')
          setBookingStatus(data.bookingStatus ?? null)
          setPaidAt(data.paidAt ?? null)
          clearTimer()
        } else if (FAILED_STATUSES.has(data.status)) {
          setStatus('FAILED')
          setBookingStatus(data.bookingStatus ?? null)
          clearTimer()
        } else if (data.status === 'AMOUNT_MISMATCH' || data.status === 'REVIEW') {
          setStatus('REVIEW')
          setBookingStatus(data.bookingStatus ?? null)
          clearTimer()
        } else if (data.status === 'NO_PAYMENT') {
          setStatus('NO_PAYMENT')
          setBookingStatus(data.bookingStatus ?? null)
          clearTimer()
        } else {
          schedulePoll(DEFAULT_POLL_INTERVAL_MS)
        }
      } catch {
        schedulePoll(DEFAULT_POLL_INTERVAL_MS)
      }
    }

    poll()
    return () => clearTimer()
  }, [bookingId, restart, reference])

  const handleCheckAgain = () => {
    setError(null)
    setRestart((r) => r + 1)
  }

  if (status === 'IDLE' || status === 'POLLING') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12">
        <Card className="max-w-md w-full text-center">
          <CardContent className="py-12">
            <Skeleton className="w-12 h-12 rounded-full mx-auto mb-4" />
            <h3 className="text-lg font-bold text-[#0F1F3D] mb-2">Processing Payment</h3>
            <p className="text-slate-600 mb-6">
              We&apos;re confirming your payment with Paystack. Please wait...
            </p>
            <div className="flex gap-2 justify-center">
              <Button variant="outline" size="sm" onClick={() => router.push(`/bookings/${bookingId}`)}>
                View Booking
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (status === 'FAILED') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12 px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent>
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-rose-100 flex items-center justify-center">
              <svg className="w-8 h-8 text-rose-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.553 0 2.51-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.466 0L3.34 16c-.771 1.333.192 3 1.732 3z" />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">Payment Not Completed</h2>
            <p className="text-slate-600 mb-6">
              {error || 'Your payment could not be confirmed. Please try again.'}
            </p>
            <div className="flex gap-2 justify-center">
              <Button variant="outline" onClick={() => router.push(`/bookings/${bookingId}`)}>
                View Booking
              </Button>
              <Button variant="primary" onClick={() => serviceId ? router.push(`/bookings/new?serviceId=${serviceId}`) : router.push(`/bookings/${bookingId}`)}>
                Book Again
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (status === 'REVIEW') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12 px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent>
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-amber-100 flex items-center justify-center">
              <svg className="w-8 h-8 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">Payment Needs Review</h2>
            <p className="text-slate-600 mb-6">
              Your payment needs review. Don&apos;t pay again. Contact support.
            </p>
            <Button variant="outline" onClick={() => router.push(`/bookings/${bookingId}`)}>
              View bookings
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (status === 'NO_PAYMENT') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12 px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent>
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-amber-100 flex items-center justify-center">
              <svg className="w-8 h-8 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">No Payment Found</h2>
            <p className="text-slate-600 mb-6">No payment record was found for this booking.</p>
            <Button variant="primary" onClick={() => router.push(`/bookings/${bookingId}`)}>
              View Booking
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (status === 'UNKNOWN') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12 px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent className="py-12">
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-slate-100 flex items-center justify-center">
              <svg className="w-8 h-8 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">Payment Confirmation Pending</h2>
            <p className="text-slate-600 mb-6">{error}</p>
            <div className="flex flex-col sm:flex-row gap-2 justify-center">
              <Button variant="outline" size="sm" onClick={handleCheckAgain}>
                Check again
              </Button>
              <Button variant="outline" size="sm" onClick={() => router.push(`/bookings/${bookingId}`)}>
                View bookings
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12">
      <Card className="max-w-md w-full text-center">
        <CardContent className="py-12">
          <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-emerald-100 flex items-center justify-center">
            <svg className="w-8 h-8 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">Payment Confirmed</h2>
          <p className="text-slate-600 mb-4">
            Your deposit of <span className="font-medium">{amount ? formatPrice(Number(amount)) : '—'}</span> has been received.
          </p>
          {bookingStatus && (
            <p className="text-sm text-slate-500 mb-6">
              Booking status: <span className="font-medium capitalize">{bookingStatus.replace(/_/g, ' ')}</span>
            </p>
          )}
          {paidAt && (
            <p className="text-xs text-slate-400 mb-8">Paid at {new Date(paidAt).toLocaleString('en-GB', { timeZone: 'Africa/Accra' })}</p>
          )}
          <Button variant="primary" onClick={() => router.push(`/bookings/${bookingId}`)}>
            View Booking
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
