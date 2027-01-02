'use client'

import { useEffect, useState, useCallback } from 'react'
import Link from 'next/link'
import { Card, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton, SkeletonCard } from '@/components/Skeleton'
import { formatCurrency } from '@/lib/currency'
import { formatGhanaPhoneNumber } from '@/lib/phone'

interface EarningsSummary {
  onlinePaid: number
  offlineRecorded: number
  awaitingPayout: number
  paidOut: number
  inDisputeWindow: number
  onHoldDisputed: number
}

interface EarningsBooking {
  id: string
  service: { id: string; title: string; slug: string } | null
  customer: { id: string; email: string; profile: { firstName: string | null; lastName: string | null; phone: string | null } } | null
  guestName: string | null
  guestPhone: string | null
  source: string
  status: string
  totalAmount: number
  currency: string
  startAt: string
  payments: Array<{
    id: string
    amount: number
    status: string
    method: string | null
    reference: string
    paidAt: string | null
  }>
}

const BOOKING_SOURCE_LABELS: Record<string, string> = {
  ONLINE: 'Online',
  WALK_IN: 'Walk-in',
  WHATSAPP: 'WhatsApp',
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

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  PAID: 'Paid',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  REFUNDED: 'Refunded',
}

export default function VendorEarningsPageClient() {
  const [summary, setSummary] = useState<EarningsSummary | null>(null)
  const [bookings, setBookings] = useState<EarningsBooking[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [limit] = useState(50)
  const [totalPages, setTotalPages] = useState(1)
  const [total, setTotal] = useState(0)

  const fetchEarnings = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      const params = new URLSearchParams({ page: page.toString(), limit: limit.toString() })
      const res = await fetch(`/api/vendor/earnings-summary?${params.toString()}`)
      if (!res.ok) {
        setError('Failed to load earnings')
        return
      }
      const data = await res.json()
      setSummary(data.summary || { onlinePaid: 0, offlineRecorded: 0, awaitingPayout: 0, paidOut: 0 })
      setBookings(data.bookings || [])
      setTotalPages(data.pagination?.totalPages || 1)
      setTotal(data.pagination?.total || 0)
    } catch (err) {
      setError('Failed to load earnings')
    } finally {
      setLoading(false)
    }
  }, [page, limit])

  useEffect(() => {
    fetchEarnings()
  }, [fetchEarnings])

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('en-GH', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  }

  const getStatusVariant = (status: string) => STATUS_VARIANTS[status] || 'default'
  const getSourceVariant = (source: string) => SOURCE_VARIANTS[source] || 'default'
  const paymentStatusVariant = (status: string) => (status === 'PAID' ? 'success' : status === 'PENDING' ? 'warning' : 'danger')

  const empty = { onlinePaid: 0, offlineRecorded: 0, awaitingPayout: 0, paidOut: 0, inDisputeWindow: 0, onHoldDisputed: 0 }
  const s = summary || empty

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <SkeletonCard />
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-slate-50 py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <EmptyState
            icon={
              <svg className="w-12 h-12 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            }
            title="Error Loading Earnings"
            description={error}
          >
            <Button onClick={() => window.location.reload()} variant="primary">
              Try Again
            </Button>
          </EmptyState>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50 py-8">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-deep-navy">Earnings</h1>
          <p className="text-slate-600 mt-1">
            Online amounts are collected by Dhream. Offline amounts are recorded by you,
            not paid out by Dhream.
          </p>
        </div>

        {/* Summary cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
          <Card variant="elevated">
            <CardContent className="p-6">
              <p className="text-sm text-slate-500 mb-1 flex items-center gap-2">
                <span className="text-info">Online</span> Paid
              </p>
              <p className="text-2xl font-bold text-emerald-600">{formatCurrency(s.onlinePaid)}</p>
              <p className="text-xs text-slate-500 mt-2">Collected by Dhream from online bookings</p>
            </CardContent>
          </Card>

          <Card variant="elevated">
            <CardContent className="p-6">
              <p className="text-sm text-slate-500 mb-1 flex items-center gap-2">
                <span className="text-success">Offline</span> Recorded
              </p>
              <p className="text-2xl font-bold text-amber-600">{formatCurrency(s.offlineRecorded)}</p>
              <p className="text-xs text-slate-500 mt-2">Recorded by you &mdash; not paid out by Dhream</p>
            </CardContent>
          </Card>

          <Card variant="elevated">
            <CardContent className="p-6">
              <p className="text-sm text-slate-500 mb-1">Awaiting Payout</p>
              <p className="text-2xl font-bold text-royal-blue">{formatCurrency(s.awaitingPayout)}</p>
              <p className="text-xs text-slate-500 mt-2">Online earnings not yet paid out</p>
            </CardContent>
          </Card>

          <Card variant="elevated">
            <CardContent className="p-6">
              <p className="text-sm text-slate-500 mb-1">Paid Out</p>
              <p className="text-2xl font-bold text-slate-700">{formatCurrency(s.paidOut)}</p>
              <p className="text-xs text-slate-500 mt-2">Payouts already sent to you</p>
            </CardContent>
          </Card>

          <Card variant="elevated">
            <CardContent className="p-6">
              <p className="text-sm text-slate-500 mb-1 flex items-center gap-2">
                <span className="text-warning">In Dispute Window</span>
              </p>
              <p className="text-2xl font-bold text-amber-600">{formatCurrency(s.inDisputeWindow)}</p>
              <p className="text-xs text-slate-500 mt-2">Completed online bookings customers can still dispute</p>
            </CardContent>
          </Card>

          <Card variant="elevated">
            <CardContent className="p-6">
              <p className="text-sm text-slate-500 mb-1 flex items-center gap-2">
                <span className="text-danger">On Hold (Disputed)</span>
              </p>
              <p className="text-2xl font-bold text-rose-600">{formatCurrency(s.onHoldDisputed)}</p>
              <p className="text-xs text-slate-500 mt-2">Online bookings with an open dispute are held</p>
            </CardContent>
          </Card>
        </div>

        {/* Bookings table */}
        <Card variant="elevated">
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Booking</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Service</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Client</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Source</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Amount</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Payment</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Date</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {bookings.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-6 py-8 text-center text-slate-500">
                        No bookings yet
                      </td>
                    </tr>
                  ) : (
                    bookings.map((b) => {
                      const clientName = b.customer
                        ? [(b.customer.profile?.firstName ?? ''), (b.customer.profile?.lastName ?? '')].filter(Boolean).join(' ') || 'Client'
                        : b.guestName || 'Guest'
                      const clientPhone = b.customer?.profile?.phone || b.guestPhone
                      const latestPayment = b.payments[0]
                      return (
                        <tr key={b.id} className="hover:bg-slate-50">
                          <td className="px-6 py-4 whitespace-nowrap">
                            <p className="font-medium text-deep-navy">#{b.id.slice(-6)}</p>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <p className="text-slate-700">{b.service?.title || 'Service'}</p>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <p className="text-slate-700">{clientName}</p>
                            {clientPhone && (
                              <p className="text-xs text-slate-500">{formatGhanaPhoneNumber(clientPhone)}</p>
                            )}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <Badge variant={getSourceVariant(b.source)} size="sm">
                              {BOOKING_SOURCE_LABELS[b.source] || b.source}
                            </Badge>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <p className="text-slate-700 font-medium">{formatCurrency(b.totalAmount)}</p>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <Badge variant={paymentStatusVariant(latestPayment?.status || 'PENDING')} size="sm">
                              {PAYMENT_STATUS_LABELS[latestPayment?.status || 'PENDING'] || 'Pending'}
                            </Badge>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                            {formatDate(b.startAt)}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <Badge variant={getStatusVariant(b.status)} size="sm">
                              {BOOKING_STATUS_LABELS[b.status] || b.status}
                            </Badge>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between p-4 border-t border-slate-200 bg-slate-50">
                <p className="text-sm text-slate-600">
                  Showing {((page - 1) * limit) + 1} to {Math.min(page * limit, total)} of {total} bookings
                </p>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1}>
                    Previous
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page === totalPages}>
                    Next
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <p className="mt-6 text-xs text-slate-400">
          Offline amounts (walk-in / WhatsApp) are recorded by you and are not part of Dhream&rsquo;s payouts.
          Use <Link href="/dashboard/vendor/payouts" className="text-royal-blue hover:underline">Payouts</Link>
          to view online payouts processed by Dhream.
        </p>
      </div>
    </div>
  )
}
