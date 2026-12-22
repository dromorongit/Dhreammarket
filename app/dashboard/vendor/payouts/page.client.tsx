'use client'

import { useEffect, useState, useCallback } from 'react'
import { Card, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton, SkeletonCard } from '@/components/Skeleton'
import { formatCurrency } from '@/lib/currency'
import { formatGhanaPhoneNumber } from '@/lib/phone'

interface Payout {
  id: string
  amount: number
  status: 'PENDING' | 'PROCESSING' | 'PAID' | 'HELD' | 'FAILED' | 'CANCELLED'
  reference?: string | null
  note?: string | null
  paidAt?: string | null
  createdAt: string
  bookings: Array<{
    id: string
    serviceTitle: string | null
    startAt: string | null
    totalAmount: number
    currency: string
    status: string
    guestName: string | null
    customerName: string | null
  }>
}

const PAYOUT_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  PROCESSING: 'Processing',
  PAID: 'Paid',
  HELD: 'Held',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
}

const PAYOUT_STATUS_VARIANTS: Record<string, 'default' | 'success' | 'warning' | 'danger' | 'info'> = {
  PENDING: 'warning',
  PROCESSING: 'info',
  PAID: 'success',
  HELD: 'danger',
  FAILED: 'danger',
  CANCELLED: 'default',
}

export default function VendorPayoutsPageClient() {
  const [payouts, setPayouts] = useState<Payout[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchPayouts = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      const res = await fetch('/api/vendor/payouts/me')
      if (!res.ok) {
        setError('Failed to load payouts')
        return
      }
      const data = await res.json()
      setPayouts(data.payouts || [])
    } catch (err) {
      setError('Failed to load payouts')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchPayouts()
  }, [fetchPayouts])

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('en-GH', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  }

  const getStatusVariant = (status: string) => PAYOUT_STATUS_VARIANTS[status] || 'default'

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
            title="Error Loading Payouts"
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
          <h1 className="text-3xl font-bold text-deep-navy">Payouts</h1>
          <p className="text-slate-600 mt-1">Read-only history of payouts processed by Dhream.</p>
        </div>

        {payouts.length === 0 ? (
          <Card>
            <CardContent className="p-12 text-center">
              <h3 className="text-lg font-medium text-slate-900 mb-2">No payouts yet</h3>
              <p className="text-slate-500">
                Payouts processed by Dhream will appear here with status, bookings, paid date and reference.
              </p>
            </CardContent>
          </Card>
        ) : (
          <Card variant="elevated">
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Amount</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Status</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Bookings</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Paid Date</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Reference</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {payouts.map((payout) => (
                      <tr key={payout.id} className="hover:bg-slate-50">
                        <td className="px-6 py-4 whitespace-nowrap">
                          <p className="font-medium text-deep-navy">{formatCurrency(payout.amount)}</p>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <Badge variant={getStatusVariant(payout.status)} size="sm">
                            {PAYOUT_STATUS_LABELS[payout.status] || payout.status}
                          </Badge>
                        </td>
                        <td className="px-6 py-4">
                          {payout.bookings.length === 0 ? (
                            <p className="text-xs text-slate-500 italic">No bookings linked</p>
                          ) : (
                            <div className="space-y-1">
                              {payout.bookings.map((b) => (
                                <div key={b.id} className="text-sm text-slate-700">
                                  {b.serviceTitle || 'Booking'} <span className="text-slate-500">({formatCurrency(b.totalAmount)})</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                          {payout.paidAt ? formatDate(payout.paidAt) : '-'}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                          {payout.reference || '-'}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                          {formatDate(payout.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        )}

        <p className="mt-6 text-xs text-slate-400">
          This is a read-only view. Payouts are created and updated by Dhream
          administrators. Offline (walk-in / WhatsApp) amounts you recorded yourself
          are not part of Dhream payouts &mdash; see Earnings for those.
        </p>
      </div>
    </div>
  )
}
