'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import Link from 'next/link'
import { Card, CardContent, CardHeader } from '@/components/Card'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Input } from '@/components/Input'
import { formatCurrency } from '@/lib/currency'
import { Skeleton } from '@/components/Skeleton'
import { BookingCard } from './BookingCard'
import { AddBookingModal } from './AddBookingModal'
import { useTimezone } from '@/hooks/useTimezone'

interface Booking {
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

export default function VendorBookingsPage() {
  const [activeView, setActiveView] = useState<'today' | 'week'>('today')
  const [bookings, setBookings] = useState<Booking[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [search, setSearch] = useState('')
  const [showAddModal, setShowAddModal] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const pullStartRef = useRef<number | null>(null)
  const { formatDate, formatTime } = useTimezone()

  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const todayEnd = new Date()
  todayEnd.setHours(23, 59, 59, 999)

  const weekStart = new Date(todayStart)
  weekStart.setDate(weekStart.getDate() - weekStart.getDay())
  const weekEnd = new Date(weekStart)
  weekEnd.setDate(weekEnd.getDate() + 6)
  weekEnd.setHours(23, 59, 59, 999)

  const fetchBookings = useCallback(async () => {
    try {
      setLoading(true)
      setError('')
      const params = new URLSearchParams()
      if (activeView === 'today') {
        params.set('startAtFrom', todayStart.toISOString())
        params.set('startAtTo', todayEnd.toISOString())
      } else {
        params.set('startAtFrom', weekStart.toISOString())
        params.set('startAtTo', weekEnd.toISOString())
      }
      if (statusFilter) params.set('status', statusFilter)
      if (search) params.set('search', search)
      params.set('limit', '100')

      const res = await fetch(`/api/vendor/bookings?${params.toString()}`)
      if (res.ok) {
        const data = await res.json()
        setBookings(data.bookings || [])
      } else {
        setError('Failed to load bookings')
      }
    } catch (err) {
      console.error('Error fetching bookings:', err)
      setError('An error occurred while loading bookings')
    } finally {
      setLoading(false)
    }
  }, [activeView, statusFilter, search, todayStart, todayEnd, weekStart, weekEnd])

  const handleRefresh = () => {
    setRefreshKey(k => k + 1)
    fetchBookings()
  }

  const handlePullStart = (e: React.TouchEvent) => {
    pullStartRef.current = e.touches[0].clientY
  }

  const handlePullMove = (e: React.TouchEvent) => {
    if (pullStartRef.current === null) return
    const delta = e.touches[0].clientY - pullStartRef.current
    if (delta > 100 && window.scrollY === 0) {
      handleRefresh()
      pullStartRef.current = null
    }
  }

  const handlePullEnd = () => {
    pullStartRef.current = null
  }

  useEffect(() => {
    fetchBookings()
  }, [fetchBookings])

  const filteredBookings = bookings.filter(booking => {
    if (statusFilter && booking.status !== statusFilter) return false
    if (search) {
      const searchLower = search.toLowerCase()
      const serviceMatch = booking.service.title.toLowerCase().includes(searchLower)
      const customerName = booking.customer?.profile
        ? `${booking.customer.profile.firstName} ${booking.customer.profile.lastName}`.toLowerCase()
        : ''
      const guestName = (booking.guestName || '').toLowerCase()
      const customerMatch = customerName.includes(searchLower)
      const guestMatch = guestName.includes(searchLower)
      if (!serviceMatch && !customerMatch && !guestMatch) return false
    }
    return true
  })

  const sortedBookings = [...filteredBookings].sort((a, b) =>
    new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
  )

  const getStatusVariant = (status: string) => STATUS_VARIANTS[status] || 'default'
  const getSourceVariant = (source: string) => SOURCE_VARIANTS[source] || 'default'

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold text-deep-navy">Bookings</h1>
            <p className="text-slate-500 mt-1">
              {activeView === 'today'
                ? `Today · ${formatDate(todayStart)}`
                : `This Week · ${formatDate(weekStart)} – ${formatDate(weekEnd)}`}
            </p>
          </div>
          <Button onClick={() => setShowAddModal(true)} variant="gradient" size="lg">
            <svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
            </svg>
            Add Booking
          </Button>
        </div>

        <div className="flex gap-2 mb-6 border-b border-slate-200">
          {(['today', 'week'] as const).map((view) => (
            <button
              key={view}
              onClick={() => setActiveView(view)}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
                activeView === view
                  ? 'border-royal-blue text-royal-blue'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
            >
              {view.charAt(0).toUpperCase() + view.slice(1)}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row gap-4 mb-6">
          <Input
            placeholder="Search service, customer, guest..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1 sm:max-w-md"
            icon={
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
            }
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-4 py-3 border border-slate-200 rounded-2xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-royal-blue min-w-[180px]"
          >
            <option value="">All Statuses</option>
            {Object.entries(BOOKING_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
          <Button variant="outline" onClick={handleRefresh} className="flex items-center gap-2">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            Refresh
          </Button>
        </div>

        {error && (
          <div className="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-xl text-sm mb-6">
            {error}
            <Button variant="ghost" size="sm" onClick={handleRefresh} className="ml-2">
              Retry
            </Button>
          </div>
        )}

        {loading ? (
          <div className="space-y-4" role="status" aria-label="Loading bookings">
            {[1, 2, 3, 4].map((i) => (
              <BookingCardSkeleton key={i} />
            ))}
          </div>
        ) : sortedBookings.length === 0 ? (
          <Card>
            <CardContent className="text-center py-16">
              <svg className="w-16 h-16 mx-auto text-slate-300 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <p className="text-slate-500 text-lg">No bookings found</p>
              <p className="text-slate-400 mt-1">
                {activeView === 'today' ? 'No bookings scheduled for today.' : 'No bookings scheduled for this week.'}
              </p>
              <Button onClick={() => setShowAddModal(true)} variant="gradient" className="mt-4">
                <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                </svg>
                Add Booking
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div
            className="space-y-4"
            onTouchStart={handlePullStart}
            onTouchMove={handlePullMove}
            onTouchEnd={handlePullEnd}
          >
            {sortedBookings.map((booking) => (
              <BookingCard
                key={booking.id}
                booking={booking}
                formatTime={formatTime}
                formatCurrency={formatCurrency}
                getStatusLabel={(s) => BOOKING_STATUS_LABELS[s] || s}
                getSourceLabel={(s) => BOOKING_SOURCE_LABELS[s] || s}
                getStatusVariant={getStatusVariant}
                getSourceVariant={getSourceVariant}
                onRefresh={handleRefresh}
              />
            ))}
          </div>
        )}
      </div>

      <AddBookingModal
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        onSuccess={handleRefresh}
      />
    </div>
  )
}

function BookingCardSkeleton() {
  return (
    <Card variant="elevated" className="p-4">
      <div className="flex items-start gap-4">
        <Skeleton className="w-16 h-16 rounded-xl flex-shrink-0" />
        <div className="flex-1 min-w-0 space-y-3">
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-1/4" />
        </div>
        <Skeleton className="w-24 h-8 rounded-lg flex-shrink-0" />
      </div>
    </Card>
  )
}