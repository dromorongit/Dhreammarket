import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import Link from 'next/link'
import { Card, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { requireAdmin } from '@/lib/adminAuth'
import { formatCurrency } from '@/lib/currency'
import { DisputeResolveForm } from './ResolveForm'

const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'

export const dynamic = 'force-dynamic'

interface DisputePayment {
  id: string
  type: string
  status: string
  amount: number
  currency: string
  reference: string | null
  paystackRef: string | null
  refundedAmount: number
  paidAt: string | null
}

interface BookingUser {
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
  customer: BookingUser
  vendor: BookingUser
  store: { id: string; name: string; isVerified: boolean; vendorReliability?: unknown }
  payments: DisputePayment[]
  statusHistory: Array<{
    id: string
    status: string
    changedBy: string | null
    actorType: string | null
    notes: string | null
    createdAt: string
  }>
}

interface DisputeDetailResponse {
  dispute: {
    id: string
    status: string
    reason: string
    description: string | null
    customerClaim: string | null
    vendorResponse: string | null
    adminNotes: string | null
    resolution: string | null
    resolvedAt: string | null
    createdAt: string
    updatedAt: string
  }
  booking: DisputeBooking
  evidence: Array<{
    id: string
    url: string
    fileName: string
    mimeType: string | null
    sizeBytes: number | null
    createdAt: string
  }>
}

function nameOf(user: BookingUser | null | undefined): string {
  if (!user) return 'Unknown'
  const first = (user.profile?.firstName ?? '').trim()
  const last = (user.profile?.lastName ?? '').trim()
  const full = `${first} ${last}`.trim()
  return full || user.email
}

export default async function AdminDisputeDetailPage({
  params,
}: {
  params: { id: string }
}) {
  // Server-side admin check on this route: app/dashboard/admin/disputes/[id]/page.tsx:58
  const cookieStore = await cookies()
  const token = cookieStore.get('token')?.value

  const admin = await requireAdmin()
  if (admin instanceof NextResponse) {
    redirect('/login?redirect=' + encodeURIComponent(`/dashboard/admin/disputes/${params.id}`))
  }

  let data: DisputeDetailResponse | null = null
  let error: string | null = null

  try {
    const res = await fetch(`${BASE_URL}/api/admin/disputes/${params.id}`, {
      headers: token ? { Cookie: `token=${token}` } : {},
      cache: 'no-store',
    })
    if (res.status === 404) {
      redirect('/dashboard/admin/disputes')
    }
    if (!res.ok) {
      error = 'Failed to load dispute'
    } else {
      data = await res.json()
    }
  } catch {
    error = 'Failed to load dispute'
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-slate-50 py-8 sm:py-12">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <Link href="/dashboard/admin/disputes">
            <Button variant="outline" size="sm">← Back to disputes</Button>
          </Link>
          <h1 className="text-3xl font-bold text-deep-navy mt-6">Dispute not found</h1>
          <p className="text-slate-600 mt-2">{error || 'The dispute does not exist.'}</p>
        </div>
      </div>
    )
  }

  const { dispute, booking, evidence } = data
  const remaining = booking.payments
    .filter((p) => p.status === 'PAID')
    .reduce((sum, p) => sum + Math.round(p.amount * 100) - Math.round(p.refundedAmount * 100), 0)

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
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-6">
          <Link href="/dashboard/admin/disputes">
            <Button variant="outline" size="sm">← Back to disputes</Button>
          </Link>
          <h1 className="text-3xl font-bold text-deep-navy mt-6">Dispute #{dispute.id.slice(0, 8)}</h1>
          <p className="text-slate-600 mt-2">
            Review the booking, payments, evidence and both parties&apos; statements before resolving.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <Card variant="elevated">
              <CardContent className="p-6">
                <h2 className="text-lg font-semibold text-slate-900 mb-4">Dispute</h2>
                <div className="space-y-4">
                  <div>
                    <p className="text-sm text-slate-500">Reason</p>
                    <p className="text-sm font-medium text-slate-900">{dispute.reason.replace(/_/g, ' ')}</p>
                  </div>
                  <div>
                    <p className="text-sm text-slate-500">Status</p>
                    <Badge variant={statusVariant(dispute.status)} size="sm">
                      {dispute.status.replace(/_/g, ' ')}
                    </Badge>
                  </div>
                  {dispute.description && (
                    <div>
                      <p className="text-sm text-slate-500">Description</p>
                      <p className="text-sm text-slate-700 whitespace-pre-line">{dispute.description}</p>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-4 pt-4 border-t border-slate-200">
                    <div>
                      <p className="text-sm text-slate-500">Opened</p>
                      <p className="text-sm text-slate-700">{formatDate(dispute.createdAt)}</p>
                    </div>
                    <div>
                      <p className="text-sm text-slate-500">Last updated</p>
                      <p className="text-sm text-slate-700">{formatDate(dispute.updatedAt)}</p>
                    </div>
                  </div>
                  {dispute.resolvedAt && (
                    <div className="pt-4 border-t border-slate-200">
                      <p className="text-sm text-slate-500">Resolved at</p>
                      <p className="text-sm text-slate-700">{formatDate(dispute.resolvedAt)}</p>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card variant="elevated">
              <CardContent className="p-6">
                <h2 className="text-lg font-semibold text-slate-900 mb-4">Booking</h2>
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <p className="text-sm text-slate-500">Booking ID</p>
                      <p className="text-sm font-mono text-slate-900">#{booking.id.slice(0, 8)}...</p>
                    </div>
                    <div>
                      <p className="text-sm text-slate-500">Status</p>
                      <p className="text-sm font-medium text-slate-900">{booking.status}</p>
                    </div>
                    <div>
                      <p className="text-sm text-slate-500">Total</p>
                      <p className="text-sm font-semibold text-slate-900">
                        {formatCurrency(booking.totalAmount)} {booking.currency}
                      </p>
                    </div>
                    <div>
                      <p className="text-sm text-slate-500">Source</p>
                      <p className="text-sm text-slate-700">{booking.source}</p>
                    </div>
                  </div>
                  <div>
                    <p className="text-sm text-slate-500">Customer</p>
                    <p className="text-sm font-medium text-slate-900">{nameOf(booking.customer)}</p>
                    <p className="text-xs text-slate-500">{booking.customer.email}</p>
                  </div>
                  <div>
                    <p className="text-sm text-slate-500">Vendor</p>
                    <p className="text-sm font-medium text-slate-900">{nameOf(booking.vendor)}</p>
                    <p className="text-xs text-slate-500">{booking.vendor.email}</p>
                  </div>
                  <div>
                    <p className="text-sm text-slate-500">Store</p>
                    <p className="text-sm font-medium text-slate-900">{booking.store.name}</p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card variant="elevated">
              <CardContent className="p-6">
                <h2 className="text-lg font-semibold text-slate-900 mb-4">Payments</h2>
                {booking.payments.length === 0 ? (
                  <p className="text-sm text-slate-500">No payments on this booking.</p>
                ) : (
                  <div className="space-y-3">
                    {booking.payments.map((p) => (
                      <div key={p.id} className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <div>
                          <p className="text-sm font-medium text-slate-900 truncate max-w-xs">{p.reference || p.id.slice(0, 8)}</p>
                          <p className="text-xs text-slate-500">{p.type} &middot; {p.status}</p>
                        </div>
                        <div className="flex items-end gap-1 sm:ml-auto">
                          <p className="text-sm font-semibold text-slate-900">
                            {formatCurrency(p.amount)} {p.currency}
                          </p>
                          {p.refundedAmount && p.refundedAmount > 0 && (
                            <p className="text-xs text-emerald-700 font-medium">
                              Refunded: {formatCurrency(p.refundedAmount)} {p.currency}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                    <div className="mt-3 pt-3 border-t border-slate-200">
                      <p className="text-xs text-slate-500">Remaining payable</p>
                      <p className="text-sm font-semibold text-slate-900">
                        {formatCurrency(remaining / 100)} {booking.currency}
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card variant="elevated">
              <CardContent className="p-6">
                <h2 className="text-lg font-semibold text-slate-900 mb-4">Evidence</h2>
                {evidence.length === 0 ? (
                  <p className="text-sm text-slate-500">No evidence attached.</p>
                ) : (
                  <div className="space-y-3">
                    {evidence.map((e) => (
                      <div key={e.id} className="flex items-start gap-3 p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <div className="w-8 h-8 rounded-lg bg-slate-200 flex-shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-slate-900 truncate">{e.fileName}</p>
                          <p className="text-xs text-slate-500">{e.mimeType || '-'} &middot; {Math.round((e.sizeBytes ?? 0) / 1024)} KB</p>
                        </div>
                        <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-xs text-royal-blue hover:underline ml-2 mt-0.5">
                          Open
                        </a>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {dispute.customerClaim && (
              <Card variant="elevated">
                <CardContent className="p-6">
                  <h2 className="text-lg font-semibold text-slate-900 mb-2">Customer&apos;s claim</h2>
                  <p className="text-sm text-slate-700 whitespace-pre-line">{dispute.customerClaim}</p>
                </CardContent>
              </Card>
            )}
            {dispute.vendorResponse && (
              <Card variant="elevated">
                <CardContent className="p-6">
                  <h2 className="text-lg font-semibold text-slate-900 mb-2">Vendor&apos;s response</h2>
                  <p className="text-sm text-slate-700 whitespace-pre-line">{dispute.vendorResponse}</p>
                </CardContent>
              </Card>
            )}
          </div>

          <div className="lg:col-span-1 space-y-6">
            <Card variant="elevated">
              <CardContent className="p-6">
                <DisputeResolveForm disputeId={dispute.id} booking={booking} />
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </div>
  )
}
