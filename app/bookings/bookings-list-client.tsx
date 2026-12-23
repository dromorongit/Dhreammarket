'use client'

import { useState, useEffect } from 'react'
import { Card, CardContent } from '@/components/Card'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton } from '@/components/Skeleton'
import { formatPrice } from '@/lib/currency'
import Link from 'next/link'

interface Booking {
  id: string
  status: string
  startAt: string
  endAt: string
  service: { id: string; title: string; slug: string; thumbnail: string | null }
  store: { id: string; name: string; slug: string }
  totalAmount: number
  currency: string
  payments: Array<{ id: string; amount: number; status: string; type: string }>
}

type Tab = 'upcoming' | 'past'

export default function BookingsListClient() {
  const [tab, setTab] = useState<Tab>('upcoming')
  const [bookings, setBookings] = useState<Booking[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetchBookings()
  }, [tab])

  const fetchBookings = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/bookings')
      if (!res.ok) throw new Error('Failed to load bookings')
      const data = await res.json()
      const all = (data.bookings || []) as Booking[]
      const now = new Date()
      const filtered = tab === 'upcoming'
        ? all.filter((b) => ['PENDING', 'CONFIRMED', 'RESCHEDULED'].includes(b.status) && new Date(b.startAt) > now)
        : all.filter((b) => !['PENDING', 'CONFIRMED', 'RESCHEDULED'].includes(b.status) || new Date(b.startAt) <= now)
      setBookings(filtered)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load bookings')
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

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 py-12">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-6">
            {[...Array(6)].map((_, i) => (
              <SkeletonCard key={i} />
            ))}
          </div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12 px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent>
            <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">{error}</h2>
            <Button variant="primary" onClick={() => window.location.reload()}>
              Try Again
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const upcomingCount = bookings.filter((b) => ['PENDING', 'CONFIRMED', 'RESCHEDULED'].includes(b.status)).length
  const pastCount = bookings.length - upcomingCount

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-[#0F1F3D]">My Bookings</h1>
            <p className="text-slate-600">Track your upcoming and past service bookings.</p>
          </div>
        </div>

        <div className="flex gap-2 mb-6">
          <button
            onClick={() => setTab('upcoming')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              tab === 'upcoming'
                ? 'bg-royal-blue text-white shadow-sm'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            Upcoming <span className="text-slate-400">({upcomingCount})</span>
          </button>
          <button
            onClick={() => setTab('past')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              tab === 'past'
                ? 'bg-royal-blue text-white shadow-sm'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            Past <span className="text-slate-400">({pastCount})</span>
          </button>
        </div>

        {bookings.length === 0 ? (
          <Card variant="elevated" className="p-12">
            <EmptyState
              icon={
                <svg className="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                </svg>
              }
              title={tab === 'upcoming' ? 'No upcoming bookings' : 'No past bookings'}
              description={tab === 'upcoming' ? "You don't have any upcoming service bookings." : "You don't have any past service bookings yet."}
              actionLabel="Browse Services"
              onAction={() => window.location.href = '/services'}
            />
          </Card>
        ) : (
          <div className="space-y-4">
            {bookings.map((booking) => (
              <Card key={booking.id} variant="elevated" className="p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    {booking.service.thumbnail ? (
                      <div className="w-8 h-8 rounded-lg overflow-hidden bg-slate-100 flex-shrink-0">
                        <img src={booking.service.thumbnail} alt={booking.service.title} className="object-cover w-full h-full" />
                      </div>
                    ) : (
                      <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center flex-shrink-0">
                        <span className="text-slate-400 text-xs">{booking.service.title.charAt(0)}</span>
                      </div>
                    )}
                    <div>
                      <div className="text-sm font-semibold text-[#0F1F3D]">{booking.service.title}</div>
                      <div className="text-xs text-slate-500">{booking.store.name}</div>
                    </div>
                  </div>
                  <Badge variant={statusVariant(booking.status)} size="sm">
                    {statusLabel(booking.status)}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm mb-3">
                  <div>
                    <div className="text-xs text-slate-500">Date</div>
                    <div className="text-slate-700 font-medium">
                      {new Date(booking.startAt).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Accra' })}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Time</div>
                    <div className="text-slate-700 font-medium">
                      {new Date(booking.startAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Accra' })}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Total</div>
                    <div className="text-slate-700 font-medium">{formatPrice(booking.totalAmount)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Status</div>
                    <div className="text-slate-700 font-medium">{statusLabel(booking.status)}</div>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Link href={`/bookings/${booking.id}`}>
                    <Button variant="outline" size="sm" className="flex-1">
                      View Details
                    </Button>
                  </Link>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function SkeletonCard() {
  return (
    <Card variant="elevated" className="p-4">
      <div className="flex items-center gap-3">
        <Skeleton className="w-8 h-8 rounded-lg" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </div>
        <Skeleton className="w-16 h-6 rounded-full" />
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        {[...Array(4)].map((_, i) => (
          <Skeleton key={i} className="h-4 rounded" />
        ))}
      </div>
      <div className="mt-4">
        <Skeleton className="h-10 w-1/2 rounded" />
      </div>
    </Card>
  )
}
