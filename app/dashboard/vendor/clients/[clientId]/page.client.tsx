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

interface ClientBooking {
  id: string
  service: { id: string; title: string; slug: string } | null
  source: string
  status: string
  totalAmount: number
  currency: string
  startAt: string
  endAt: string | null
  confirmedAt: string | null
  completedAt: string | null
  noShowAt: string | null
  cancelledAt: string | null
  guestName: string | null
  guestPhone: string | null
  customer: { id: string; email: string; profile: { firstName: string | null; lastName: string | null; phone: string | null } } | null
  payments: Array<{
    id: string
    amount: number
    status: string
    method: string | null
    reference: string
    paidAt: string | null
  }>
}

interface ClientDetail {
  id: string
  name: string
  phone: string
  rawPhone: string | null
  visits: number
  lastVisit: string | null
  totalSpent: number
  noShows: number
  bookings: ClientBooking[]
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

export default function VendorClientDetailPageClient({
  clientId,
}: {
  clientId: string
}) {
  const [detail, setDetail] = useState<ClientDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchDetail = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      const res = await fetch(`/api/vendor/clients/${encodeURIComponent(clientId)}`)
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        setError(data.error || 'Failed to load client details')
        return
      }
      const data = await res.json()
      setDetail(data.client || null)
    } catch (err) {
      setError('Failed to load client details')
    } finally {
      setLoading(false)
    }
  }, [clientId])

  useEffect(() => {
    fetchDetail()
  }, [fetchDetail])

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return '—'
    return new Date(dateStr).toLocaleDateString('en-GH', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  }

  const getStatusVariant = (status: string) => STATUS_VARIANTS[status] || 'default'
  const getSourceVariant = (source: string) => SOURCE_VARIANTS[source] || 'default'

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <SkeletonCard />
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gray-50 py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <Card>
            <CardContent className="p-8 text-center">
              <h2 className="text-xl font-semibold text-gray-900 mb-2">Error Loading Client</h2>
              <p className="text-gray-600 mb-6">{error}</p>
              <Button asChild>
                <Link href="/dashboard/vendor/clients">Return to Clients</Link>
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    )
  }

  if (!detail) {
    return (
      <div className="min-h-screen bg-gray-50 py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <EmptyState title="Client not found" description="This client could not be found.">
            <Button asChild variant="primary">
              <Link href="/dashboard/vendor/clients">Return to Clients</Link>
            </Button>
          </EmptyState>
        </div>
      </div>
    )
  }

  const clientName = detail.name || 'Client'
  const displayPhone = detail.phone ? formatGhanaPhoneNumber(detail.phone) : 'No phone'

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <Link
              href="/dashboard/vendor/clients"
              className="text-orange-600 hover:text-orange-700 text-sm font-medium inline-flex items-center mb-4"
            >
              <svg className="w-4 h-4 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7" />
              </svg>
              Back to Clients
            </Link>
            <h1 className="text-2xl font-bold text-gray-900">{clientName}</h1>
            <p className="text-gray-600 mt-1">{displayPhone}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
          <Card variant="elevated">
            <CardContent className="p-6">
              <p className="text-sm text-slate-500 mb-1">Total Visits</p>
              <p className="text-3xl font-bold text-deep-navy">{detail.visits}</p>
            </CardContent>
          </Card>
          <Card variant="elevated">
            <CardContent className="p-6">
              <p className="text-sm text-slate-500 mb-1">Total Spent</p>
              <p className="text-3xl font-bold text-emerald-600">{formatCurrency(detail.totalSpent)}</p>
            </CardContent>
          </Card>
          <Card variant="elevated">
            <CardContent className="p-6">
              <p className="text-sm text-slate-500 mb-1">No-shows</p>
              <p className="text-3xl font-bold text-rose-600">{detail.noShows}</p>
            </CardContent>
          </Card>
        </div>

        <div className="mb-8">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">Booking History</h2>
          {detail.bookings.length === 0 ? (
            <Card>
              <CardContent className="p-8 text-center">
                <p className="text-gray-500">No bookings recorded for this client.</p>
              </CardContent>
            </Card>
          ) : (
            <Card variant="elevated">
              <CardContent className="p-0">
                <table className="w-full">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Service</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Source</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Date</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Amount</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {detail.bookings.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50">
                        <td className="px-6 py-4 whitespace-nowrap">
                          <p className="text-slate-700">{b.service?.title || 'Service'}</p>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <Badge variant={getSourceVariant(b.source)} size="sm">
                            {BOOKING_SOURCE_LABELS[b.source] || b.source}
                          </Badge>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                          {formatDate(b.startAt)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <p className="text-slate-700 font-medium">{formatCurrency(b.totalAmount)}</p>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <Badge variant={getStatusVariant(b.status)} size="sm">
                            {BOOKING_STATUS_LABELS[b.status] || b.status}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}
