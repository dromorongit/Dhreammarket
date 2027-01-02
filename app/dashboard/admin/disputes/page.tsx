import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import Link from 'next/link'
import { Card, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { EmptyState } from '@/components/EmptyState'
import { requireAdmin } from '@/lib/adminAuth'
import { formatCurrency } from '@/lib/currency'

const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'

export const dynamic = 'force-dynamic'

const STATUS_FILTERS: Array<{ value: string; label: string }> = [
  { value: '', label: 'All statuses' },
  { value: 'OPEN', label: 'Open' },
  { value: 'UNDER_REVIEW', label: 'Under review' },
  { value: 'RESOLVED_CUSTOMER', label: 'Resolved (customer)' },
  { value: 'RESOLVED_VENDOR', label: 'Resolved (vendor)' },
  { value: 'RESOLVED_SPLIT', label: 'Resolved (split)' },
  { value: 'CLOSED', label: 'Closed' },
]

interface DisputeBookingPayment {
  id: string
  status: string
  amount: number
  currency: string
  paystackRef: string | null
  refundedAmount: number
}

interface DisputeBookingCustomer {
  id: string
  email: string
  profile: { firstName: string | null; lastName: string | null }
}

interface DisputeBooking {
  id: string
  status: string
  totalAmount: number
  currency: string
  source: string
  completedAt: string | null
  noShowAt: string | null
  disputedAt: string | null
  customer: DisputeBookingCustomer
  vendor: DisputeBookingCustomer
  store: { id: string; name: string; isVerified: boolean }
  payments: DisputeBookingPayment[]
}

interface ListDispute {
  id: string
  status: string
  reason: string
  overdue: boolean
  slaHours: number
  ageHours: number
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
  evidenceCount: number
  booking: DisputeBooking
}

interface DisputesListResponse {
  disputes: ListDispute[]
  pagination: { page: number; limit: number; total: number; totalPages: number }
  slaHours: number
}

function nameOf(user: DisputeBookingCustomer | null | undefined): string {
  if (!user) return 'Unknown'
  const first = (user.profile?.firstName ?? '').trim()
  const last = (user.profile?.lastName ?? '').trim()
  const full = `${first} ${last}`.trim()
  return full || user.email
}

export default async function AdminDisputesPage({
  searchParams,
}: {
  searchParams: { [key: string]: string | string[] | undefined }
}) {
  // Server-side admin check on this route: app/dashboard/admin/disputes/page.tsx:49
  const cookieStore = await cookies()
  const token = cookieStore.get('token')?.value

  const admin = await requireAdmin()
  if (admin instanceof NextResponse) {
    redirect('/login?redirect=' + encodeURIComponent('/dashboard/admin/disputes'))
  }

  const rawStatus = searchParams.status
  const status = typeof rawStatus === 'string' ? rawStatus : Array.isArray(rawStatus) ? rawStatus[0] : ''
  const page = Math.max(1, parseInt(String(searchParams.page ?? '1'), 10))
  const limit = Math.min(50, Math.max(1, parseInt(String(searchParams.limit ?? '50'), 10)))

  const qs = new URLSearchParams()
  qs.set('page', String(page))
  qs.set('limit', String(limit))
  if (status) qs.set('status', status)

  let disputes: ListDispute[] = []
  let pagination = { page, limit, total: 0, totalPages: 0 }
  let slaHours = 72
  let error: string | null = null

  try {
    const res = await fetch(`${BASE_URL}/api/admin/disputes?${qs}`, {
      headers: token ? { Cookie: `token=${token}` } : {},
      cache: 'no-store',
    })
    if (!res.ok) {
      error = 'Failed to load disputes'
    } else {
      const data = (await res.json()) as DisputesListResponse
      disputes = data.disputes ?? []
      pagination = data.pagination ?? { page, limit, total: 0, totalPages: 0 }
      slaHours = typeof data.slaHours === 'number' ? data.slaHours : 72
    }
  } catch {
    error = 'Failed to load disputes'
  }

  const statusLabel = STATUS_FILTERS.find((f) => f.value === status)?.label || status || 'All statuses'

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return '-'
    return new Date(dateStr).toLocaleDateString('en-GH', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  }

  const statusVariant = (status: string): 'default' | 'success' | 'warning' | 'danger' | 'info' => {
    switch (status) {
      case 'OPEN':
      case 'UNDER_REVIEW':
        return 'warning'
      case 'RESOLVED_CUSTOMER':
      case 'RESOLVED_VENDOR':
      case 'RESOLVED_SPLIT':
        return 'success'
      case 'CLOSED':
        return 'danger'
      default:
        return 'default'
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 py-8 sm:py-12">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-8">
          <Link href="/dashboard/admin">
            <Button variant="outline" size="sm">
              ← Back to dashboard
            </Button>
          </Link>
          <h1 className="text-3xl sm:text-4xl font-bold text-deep-navy mt-6">Booking Disputes</h1>
          <p className="text-slate-600 mt-2">
            Review and resolve booking disputes raised by customers and vendors.
          </p>
        </div>

        {error && (
          <div className="mb-6 rounded-lg border border-rose-200 bg-rose-50 p-4 text-rose-800 text-sm">
            {error}
          </div>
        )}

        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
          <form className="flex flex-col sm:flex-row gap-3 items-start sm:items-end" onSubmit={(e) => {
            e.preventDefault()
          }}>
            <label className="text-sm font-medium text-slate-700 hidden sm:block">Status</label>
            <select
              value={status}
              onChange={(e) => {
                const url = new URL(window.location.href)
                url.searchParams.set('status', e.target.value)
                url.searchParams.set('page', '1')
                window.location.href = url.toString()
              }}
              className="px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-royal-blue focus:border-transparent text-sm min-h-[44px]"
            >
              {STATUS_FILTERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
            <span className="text-sm text-slate-500 self-end sm:self-center">
              SLA: {slaHours}h
            </span>
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm divide-y divide-slate-200">
            <thead className="bg-slate-50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-500 uppercase">Dispute</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-500 uppercase">Booking</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-500 uppercase">Customer</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-500 uppercase">Vendor / Store</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-500 uppercase">Amount</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-500 uppercase">Status</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-500 uppercase">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {disputes.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                    No disputes{status ? ` with status "${statusLabel}"` : ''} found.
                  </td>
                </tr>
              ) : (
                disputes.map((dispute) => (
                  <tr key={dispute.id} className="hover:bg-slate-50">
                    <td className="px-4 py-4">
                      <div className="font-medium text-slate-900 truncate max-w-xs">
                        #{dispute.id.slice(0, 8)}
                      </div>
                      <p className="text-xs text-slate-500">{formatDate(dispute.createdAt)}</p>
                      {dispute.overdue && (
                        <span className="inline-flex items-center gap-1 mt-1 text-xs font-medium text-rose-600">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.694-1.333 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                          </svg>
                          Overdue
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-4">
                      <p className="font-medium text-slate-900 truncate max-w-xs">
                        #{dispute.booking.id.slice(0, 8)}
                      </p>
                      <p className="text-xs text-slate-500">{dispute.booking.status}</p>
                    </td>
                    <td className="px-4 py-4">
                      <p className="font-medium text-slate-900 truncate max-w-xs">{nameOf(dispute.booking.customer)}</p>
                      <p className="text-xs text-slate-500">{dispute.booking.customer?.email}</p>
                    </td>
                    <td className="px-4 py-4">
                      <p className="font-medium text-slate-900 truncate max-w-xs">
                        {nameOf(dispute.booking.vendor)}
                      </p>
                      <p className="text-xs text-slate-500">{dispute.booking.store.name}</p>
                    </td>
                    <td className="px-4 py-4 font-medium text-slate-900">
                      {formatCurrency(dispute.booking.totalAmount)} {dispute.booking.currency}
                    </td>
                    <td className="px-4 py-4">
                      <Badge variant={statusVariant(dispute.status)} size="sm">
                        {dispute.status.replace(/_/g, ' ')}
                      </Badge>
                    </td>
                    <td className="px-4 py-4">
                      <Link
                        href={`/dashboard/admin/disputes/${dispute.id}`}
                        className="text-sm text-royal-blue hover:underline min-h-[44px] block"
                      >
                        View details
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {pagination.totalPages > 1 && (
          <div className="mt-6 flex items-center justify-between">
            <div className="text-sm text-slate-600">
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} disputes)
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={pagination.page === 1}
                onClick={() => {
                  const url = new URL(window.location.href)
                  url.searchParams.set('page', String(pagination.page - 1))
                  window.location.href = url.toString()
                }}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => {
                  const url = new URL(window.location.href)
                  url.searchParams.set('page', String(pagination.page + 1))
                  window.location.href = url.toString()
                }}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
