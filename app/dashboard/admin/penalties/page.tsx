'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Card, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { EmptyState } from '@/components/EmptyState'

interface Penalty {
  id: string
  status: 'ACTIVE' | 'WAIVED'
  type: 'PROVIDER_NO_SHOW' | 'VENDOR_CANCEL'
  note: string | null
  createdAt: string
  store: { id: string; name: string } | null
  booking: { id: string; status: string; totalAmount: number; customerId: string } | null
  bookingsPaused?: boolean
}

interface Pagination {
  page: number
  limit: number
  total: number
  totalPages: number
}

interface PenaltiesResponse {
  penalties: Penalty[]
  pagination: Pagination
  error?: string
}

function formatDate(value: string | null): string {
  if (!value) return '-'
  return new Date(value).toLocaleDateString('en-GH', { year: 'numeric', month: 'short', day: 'numeric' })
}

function typeVariant(type: string): 'default' | 'success' | 'warning' | 'danger' | 'info' {
  if (type === 'PROVIDER_NO_SHOW') return 'danger'
  if (type === 'VENDOR_CANCEL') return 'warning'
  return 'default'
}

function statusVariant(status: string): 'default' | 'success' | 'warning' | 'danger' | 'info' {
  if (status === 'ACTIVE') return 'warning'
  return 'default'
}

function typeLabel(type: string): string {
  if (type === 'PROVIDER_NO_SHOW') return 'Provider No-Show'
  if (type === 'VENDOR_CANCEL') return 'Vendor Cancel'
  return type
}

export default function AdminPenaltiesPage() {
  const [penalties, setPenalties] = useState<Penalty[]>([])
  const [pagination, setPagination] = useState<Pagination>({ page: 1, limit: 20, total: 0, totalPages: 0 })
  const [filters, setFilters] = useState({ status: '', type: '' })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [waiving, setWaiving] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [confirmError, setConfirmError] = useState<string | null>(null)

  const fetchPenalties = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams()
      params.set('page', String(pagination.page))
      params.set('limit', String(pagination.limit))
      if (filters.status) params.set('status', filters.status)
      if (filters.type) params.set('type', filters.type)

      const response = await fetch(`/api/admin/penalties?${params}`)
      const data = (await response.json()) as PenaltiesResponse
      if (!response.ok) {
        setError(data.error || 'Failed to load penalties')
        return
      }
      setPenalties(data.penalties)
      setPagination(data.pagination)
    } catch {
      setError('Failed to fetch penalties')
    } finally {
      setLoading(false)
    }
  }, [pagination.page, pagination.limit, filters.status, filters.type])

  useEffect(() => {
    fetchPenalties()
  }, [fetchPenalties])

  const waivePenalty = async (id: string) => {
    setConfirmError(null)
    setWaiving(id)
    try {
      const response = await fetch('/api/admin/penalties', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action: 'waive' }),
      })
      const data = await response.json().catch(() => ({} as Record<string, unknown>))
      if (!response.ok) {
        setConfirmError((data.error as string | undefined) || 'Failed to waive penalty')
        setWaiving(null)
        return
      }
      setConfirmId(null)
      setWaiving(null)
      await fetchPenalties()
    } catch {
      setConfirmError('An error occurred while waiving the penalty')
      setWaiving(null)
    }
  }

  const handlePageChange = (page: number) => {
    if (page < 1 || page > pagination.totalPages) return
    setPagination(prev => ({ ...prev, page }))
  }

  const activeCount = penalties.filter(p => p.status === 'ACTIVE').length

  return (
    <div className="min-h-screen bg-slate-50 py-6 sm:py-12">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-8">
          <Link href="/dashboard/admin">
            <Button variant="outline" size="sm">
              ← Back to dashboard
            </Button>
          </Link>
          <h1 className="text-2xl sm:text-3xl font-bold text-deep-navy mt-6 sm:mt-0">Vendor Penalties</h1>
          <p className="text-slate-600 mt-2 sm:mt-3">
            Penalties applied to stores for provider no-shows and vendor cancellations. Waiving a penalty
            marks it WAIVED; it does not reverse an auto-pause.
          </p>
        </div>

        {error && (
          <div className="mb-6 rounded-lg border border-rose-200 bg-rose-50 p-4 text-rose-800 text-sm">
            {error}
          </div>
        )}

        <div className="mb-6 flex flex-col sm:flex-row sm:items-end gap-4">
          <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
            <label className="text-xs font-medium text-slate-500 uppercase mb-1 sm:mb-0">Status</label>
            <select
              value={filters.status}
              onChange={e => {
                setFilters(prev => ({ ...prev, status: e.target.value }))
                setPagination(prev => ({ ...prev, page: 1 }))
              }}
              className="block w-full sm:w-48 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-royal-blue focus:border-transparent"
            >
              <option value="">All statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="WAIVED">Waived</option>
            </select>
            <label className="text-xs font-medium text-slate-500 uppercase mb-1 sm:mb-0">Type</label>
            <select
              value={filters.type}
              onChange={e => {
                setFilters(prev => ({ ...prev, type: e.target.value }))
                setPagination(prev => ({ ...prev, page: 1 }))
              }}
              className="block w-full sm:w-48 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-royal-blue focus:border-transparent"
            >
              <option value="">All types</option>
              <option value="PROVIDER_NO_SHOW">Provider No-Show</option>
              <option value="VENDOR_CANCEL">Vendor Cancel</option>
            </select>
            <Button
              onClick={() => {
                setFilters({ status: '', type: '' })
                setPagination(prev => ({ ...prev, page: 1 }))
              }}
              variant="outline"
              size="sm"
            >
              Reset filters
            </Button>
          </div>
          <div className="flex items-center gap-2 text-sm text-slate-600">
            <span>Showing {((pagination.page - 1) * pagination.limit) + 1} to {Math.min(pagination.page * pagination.limit, pagination.total)} of {pagination.total}</span>
          </div>
        </div>

        {penalties.length === 0 && !loading ? (
          <EmptyState
            title="No penalties found"
            description="No vendor penalties match the current filters."
            actionLabel="Back to dashboard"
            actionHref="/dashboard/admin"
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {penalties.map((penalty) => {
              const confirming = confirmId === penalty.id
              return (
                <Card key={penalty.id} variant="elevated" className="overflow-hidden flex flex-col">
                  <CardContent className="p-4 sm:p-6 flex-1">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-mono font-bold text-slate-900 truncate">
                          #{penalty.id.slice(0, 8)}
                        </p>
                        <p className="text-xs text-slate-500">
                          {penalty.store?.name ?? 'Store'} · {formatDate(penalty.createdAt)}
                        </p>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2 items-end sm:items-start">
                        <Badge variant={statusVariant(penalty.status)} size="sm">
                          {penalty.status}
                        </Badge>
                        <Badge variant={typeVariant(penalty.type)} size="sm">
                          {typeLabel(penalty.type)}
                        </Badge>
                        {penalty.bookingsPaused && (
                          <Badge variant="danger" size="sm">Bookings paused</Badge>
                        )}
                      </div>
                    </div>

                    {penalty.booking && (
                      <div className="space-y-2 mb-4">
                        <p className="text-xs font-medium text-slate-600 uppercase mb-1">Booking</p>
                        <p className="text-sm font-medium text-deep-navy truncate">
                          #{penalty.booking.id.slice(0, 8)} · {penalty.booking.status}
                        </p>
                        <p className="text-xs text-slate-500">
                          {penalty.booking.customerId ? penalty.booking.customerId.slice(0, 8) : 'guest'}
                        </p>
                      </div>
                    )}

                    {penalty.note && (
                      <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
                        <p className="text-xs font-medium text-slate-700 mb-1">Note</p>
                        <p className="text-sm text-slate-600">{penalty.note}</p>
                      </div>
                    )}
                  </CardContent>

                  <div className="border-t bg-white p-3 sm:p-4">
                    {confirming ? (
                      <div className="space-y-3">
                        <p className="text-xs font-medium text-slate-700">Confirm waive</p>
                        <p className="text-xs text-slate-500">
                          Waiving marks penalty #{penalty.id.slice(0, 8)} as WAIVED. It does not unpause the store.
                        </p>
                        {confirmError && (
                          <div className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-rose-800 text-xs">
                            {confirmError}
                          </div>
                        )}
                        <div className="flex flex-col sm:flex-row gap-2 justify-end">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setConfirmId(null)}
                            disabled={waiving === penalty.id}
                          >
                            Cancel
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => waivePenalty(penalty.id)}
                            disabled={waiving === penalty.id || confirmId !== penalty.id}
                          >
                            {waiving === penalty.id ? 'Waiving...' : 'Waive penalty'}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col sm:flex-row gap-2 justify-end">
                        {penalty.status === 'ACTIVE' ? (
                          <Button
                            size="sm"
                            onClick={() => {
                              setConfirmError(null)
                              setConfirmId(penalty.id)
                            }}
                            disabled={waiving === penalty.id}
                          >
                            Waive penalty
                          </Button>
                        ) : (
                          <Button variant="outline" size="sm" disabled>
                            Waived
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </Card>
              )
            })}
          </div>
        )}

        {pagination.totalPages > 1 && (
          <div className="mt-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <Button
                variant="outline"
                size="sm"
                onClick={() => handlePageChange(pagination.page - 1)}
                disabled={pagination.page === 1 || loading}
              >
                ← Prev
              </Button>
              <span>Page {pagination.page} of {pagination.totalPages}</span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handlePageChange(pagination.page + 1)}
                disabled={pagination.page >= pagination.totalPages || loading}
              >
                Next →
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-500">Limit</span>
              <select
                value={pagination.limit}
                onChange={e => setPagination(prev => ({ ...prev, limit: Number(e.target.value), page: 1 }))}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs focus:ring-2 focus:ring-royal-blue focus:border-transparent"
              >
                { [20, 50, 100].map((limit) => (
                  <option key={limit} value={limit}>
                    {limit}
                  </option>
                )) }
              </select>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
