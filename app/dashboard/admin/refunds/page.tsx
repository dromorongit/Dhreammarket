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
import { getPrisma } from '@/lib/prisma'
import { detectOwedBookings, type OwedBooking, type RefundOwedBooking } from '@/lib/booking/refunds-owed'
import { RefundConfirmDialog } from './RefundConfirmDialog'
import { ManualCheckActionDialog } from './ManualCheckActionDialog'
export const dynamic = 'force-dynamic'

function formatDate(value: string | Date | null): string {
  if (!value) return '-'
  return new Date(value).toLocaleDateString('en-GH', { year: 'numeric', month: 'short', day: 'numeric' })
}

function statusVariant(status: string): 'default' | 'success' | 'warning' | 'danger' | 'info' {
  switch (status) {
    case 'CANCELLED':
    case 'NO_SHOW':
    case 'PENDING':
      return 'warning'
    case 'REFUNDED':
      return 'success'
    default:
      return 'default'
  }
}

function kindVariant(kind: OwedBooking['kind']): 'default' | 'success' | 'warning' | 'danger' | 'info' {
  switch (kind) {
    case 'manual-check':
      return 'danger'
    case 'incomplete':
      return 'warning'
    case 'no-show':
      return 'info'
    default:
      return 'default'
  }
}

export default async function AdminRefundsPage() {
  // Server-side admin check on this route: app/dashboard/admin/refunds/page.tsx
  const cookieStore = await cookies()
  const token = cookieStore.get('token')?.value

  const admin = await requireAdmin()
  if (admin instanceof NextResponse) {
    redirect('/login?redirect=' + encodeURIComponent('/dashboard/admin/refunds'))
  }

  let bookings: RefundOwedBooking[] = []
  let error: string | null = null

  try {
    const fetched = await getPrisma().booking.findMany({
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: {
        id: true,
        status: true,
        startAt: true,
        cancelledAt: true,
        noShowAt: true,
        cancellationReason: true,
        policySnapshot: true,
        currency: true,
        createdAt: true,
        customer: {
          select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } },
        },
        vendor: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
        store: { select: { name: true } },
        service: { select: { title: true } },
        payments: {
          select: {
            id: true,
            status: true,
            amount: true,
            currency: true,
            reference: true,
            paystackRef: true,
            paystackRefundRef: true,
            refundedAmount: true,
          },
        },
        refundClaims: { select: { progress: true } },
        vendorPenalties: { select: { type: true } },
      },
    })
    bookings = fetched as unknown as RefundOwedBooking[]
  } catch {
    error = 'Failed to load refunds'
  }

  const owed = detectOwedBookings(bookings)
  const totalOwed = owed.reduce((sum, entry) => sum + entry.owed, 0)
  const manualCheckCount = owed.filter((entry) => entry.manualCheck).length

  return (
    <div className="min-h-screen bg-slate-50 py-6 sm:py-12">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-8">
          <Link href="/dashboard/admin">
            <Button variant="outline" size="sm">
              ← Back to dashboard
            </Button>
          </Link>
          <h1 className="text-2xl sm:text-3xl font-bold text-deep-navy mt-6 sm:mt-0">Booking Refunds</h1>
          <p className="text-slate-600 mt-2 sm:mt-3">
            Bookings where the customer is still owed a refund (cancel, no-show,
            decline, timeout or webhook), plus payments flagged for manual check
            in Paystack. Amounts owed follow each booking&apos;s policy, not the
            full deposit.
          </p>
        </div>

        {error && (
          <div className="mb-6 rounded-lg border border-rose-200 bg-rose-50 p-4 text-rose-800 text-sm">
            {error}
          </div>
        )}

        <div className="mb-6 grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Card variant="outline" padding="md">
            <CardContent className="space-y-2">
              <p className="text-xs text-slate-500">Bookings owed refunds</p>
              <p className="text-lg font-bold text-slate-900">{owed.length}</p>
            </CardContent>
          </Card>
          <Card variant="outline" padding="md">
            <CardContent className="space-y-2">
              <p className="text-xs text-slate-500">Total owed</p>
              <p className="text-lg font-bold text-slate-900">{formatCurrency(totalOwed)}</p>
            </CardContent>
          </Card>
          <Card variant="outline" padding="md">
            <CardContent className="space-y-2">
              <p className="text-xs text-slate-500">Manual check in Paystack</p>
              <p className="text-lg font-bold text-slate-900">{manualCheckCount}</p>
            </CardContent>
          </Card>
          <Card variant="outline" padding="md">
            <CardContent className="space-y-2">
              <p className="text-xs text-slate-500">Status filter</p>
              <p className="text-sm font-medium text-slate-900">Any status (manual check can appear in any booking status)</p>
            </CardContent>
          </Card>
        </div>

        {owed.length === 0 ? (
          <EmptyState
            title="No refunds owed"
            description="No cancelled or no-show bookings have a refund still due under their policy, and no payments are awaiting a manual check in Paystack."
            actionLabel="Back to dashboard"
            actionHref="/dashboard/admin"
          />
        ) : (
          <div className="space-y-4">
            {owed.map((entry) => (
              <Card key={entry.bookingId} variant="elevated" className="overflow-hidden">
                <CardContent className="p-4 sm:p-6">
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-3">
                    <div>
                      <p className="text-xs font-mono font-bold text-slate-900 truncate max-w-xs sm:max-w-none">
                        #{entry.bookingId.slice(0, 8)}
                      </p>
                      <p className="text-xs text-slate-500">{formatDate(entry.createdAt)}</p>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2 items-end sm:items-start">
                      <Badge variant={statusVariant(entry.status)} size="sm">
                        {entry.status}
                      </Badge>
                      <Badge variant={kindVariant(entry.kind)} size="sm">
                        {entry.kind.replace('-', ' ')}
                      </Badge>
                    </div>
                  </div>

                  <div className="space-y-2 mb-4">
                    <p className="text-sm font-medium text-slate-900 truncate">
                      {entry.serviceTitle ?? 'Booking'}
                    </p>
                    <p className="text-xs text-slate-500">
                      {entry.customerName} · {entry.vendorName} · {entry.storeName ?? ''}
                    </p>
                    <p className="text-xs text-slate-500">
                      Starts {formatDate(entry.startAt)}
                    </p>
                  </div>

                  <div className="mb-4">
                    <p className="text-xs font-medium text-slate-600 uppercase mb-1">Amount owed (per booking policy)</p>
                    <p className="text-lg font-bold text-deep-navy">
                      {formatCurrency(entry.owed)}
                    </p>
                    <p className="text-xs text-slate-500">
                      Of {formatCurrency(entry.payable)} paid and not yet refunded
                      {entry.manualCheck && entry.reserved > 0 ? `, ${formatCurrency(entry.reserved)} reserved` : ''}
                    </p>
                  </div>

                  <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-xs font-medium text-slate-700 mb-1">How this was detected</p>
                    <p className="text-sm text-slate-600">{entry.detection}</p>
                    {entry.manualCheck && entry.paymentId && (
                      <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                        <p className="text-xs font-medium text-amber-800 mb-1">
                          Manual check — do not resend to Paystack
                        </p>
                        <p className="text-xs font-mono text-amber-700 truncate sm:max-w-xs mb-1">
                          {entry.reference}
                        </p>
                        <p className="text-xs text-amber-600 mb-3">
                          Reserved: {formatCurrency(entry.reserved)}. Verify this reference in Paystack before
                          releasing any funds.
                        </p>
                        <ManualCheckActionDialog
                          bookingId={entry.bookingId}
                          paymentId={entry.paymentId}
                          reserved={entry.reserved}
                          currency={entry.currency}
                          action="refunded"
                        />
                        <ManualCheckActionDialog
                          bookingId={entry.bookingId}
                          paymentId={entry.paymentId}
                          reserved={entry.reserved}
                          currency={entry.currency}
                          action="not-refunded"
                        />
                      </div>
                    )}
                  </div>

                  {!entry.manualCheck && (
                    <RefundConfirmDialog
                      bookingId={entry.bookingId}
                      owed={entry.owed}
                      currency={entry.currency}
                      reason={entry.reason}
                      detection={entry.detection}
                    />
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
