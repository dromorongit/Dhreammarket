'use client'

import { useCallback, useEffect, useState } from 'react'
import { Card, CardContent, CardHeader } from '@/components/Card'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton, SkeletonCard } from '@/components/Skeleton'
import { Input } from '@/components/Input'
import { Textarea } from '@/components/Textarea'

interface VendorPayout {
  id: string
  vendorId: string
  storeId: string
  amount: number
  status: 'PENDING' | 'PROCESSING' | 'PAID' | 'FAILED' | 'CANCELLED'
  reference?: string
  note?: string
  paidAt?: string
  paidBy?: string
  createdAt: string
  updatedAt?: string
  bookingIds?: string[]
  itemCount?: number
  vendor: {
    id: string
    email: string
    profile?: {
      firstName?: string
      lastName?: string
    }
  }
  store: {
    id: string
    name: string
  }
}

interface Vendor {
  id: string
  name: string
  user: {
    id: string
    email: string
  }
}

interface EligibleBooking {
  id: string
  storeId: string
  vendorId: string
  amount: number
  payoutPesewas: number
  currency: string
  completedAt: string | null
}

interface PayoutPreview {
  vendorId: string
  bookingCount: number
  totalPesewas: number
  total: number
  bookings: EligibleBooking[]
}

type BatchStep = 'idle' | 'select' | 'preview' | 'confirm'

export default function BookingPayoutsPage() {
  const [payouts, setPayouts] = useState<VendorPayout[]>([])
  const [vendors, setVendors] = useState<Vendor[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 0 })
  const [filters, setFilters] = useState({ status: '', vendorId: '' })

  // Create batch flow (confirm steps)
  const [batchStep, setBatchStep] = useState<BatchStep>('idle')
  const [selectedVendor, setSelectedVendor] = useState<Vendor | null>(null)
  const [preview, setPreview] = useState<PayoutPreview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [batchNote, setBatchNote] = useState('')
  const [creating, setCreating] = useState(false)

  // Mark paid flow (confirm step with required reference)
  const [payPayoutId, setPayPayoutId] = useState<string | null>(null)
  const [payReference, setPayReference] = useState('')
  const [payError, setPayError] = useState<string | null>(null)
  const [paying, setPaying] = useState(false)

  const fetchPayouts = useCallback(async () => {
    try {
      setLoading(true)
      const params = new URLSearchParams()
      params.set('page', pagination.page.toString())
      params.set('limit', pagination.limit.toString())
      if (filters.status) params.set('status', filters.status)
      if (filters.vendorId) params.set('vendorId', filters.vendorId)
      params.set('kind', 'booking')

      const response = await fetch(`/api/admin/payouts?${params}`)
      const data = await response.json()
      if (!response.ok) {
        setError(data.error || 'Failed to load payouts')
        return
      }
      setPayouts(data.payouts || [])
      setPagination(prev => ({ ...prev, ...data.pagination }))
    } catch (err) {
      setError('Failed to fetch payouts')
      console.error(err)
    } finally {
      setLoading(false)
    }
  }, [pagination.page, pagination.limit, filters.status, filters.vendorId])

  const fetchVendors = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/vendors')
      const data = await response.json()
      if (response.ok) {
        setVendors((data.vendors || []).map((v: any) => ({
          id: v.id,
          name: v.name,
          user: { id: v.user.id, email: v.user.email },
        })))
      }
    } catch (err) {
      console.error('Error fetching vendors:', err)
    }
  }, [])

  const fetchPreview = useCallback(async () => {
    if (!selectedVendor) return
    setPreview(null)
    setPreviewError(null)
    try {
      const response = await fetch(`/api/admin/payouts/preview?vendorId=${selectedVendor.user.id}`)
      const data = await response.json()
      if (!response.ok) {
        setPreviewError(data.error || 'Failed to load eligible bookings')
        return
      }
      setPreview(data)
    } catch (err) {
      setPreviewError('Failed to load eligible bookings')
      console.error(err)
    }
  }, [selectedVendor])

  useEffect(() => {
    fetchPayouts()
    fetchVendors()
  }, [fetchPayouts, fetchVendors])

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-GH', {
      style: 'currency',
      currency: 'GHS',
    }).format(amount)
  }

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('en-GH', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  }

  const getStatusBadge = (status: string) => {
    const colors: Record<string, string> = {
      PENDING: 'bg-yellow-100 text-yellow-800',
      PROCESSING: 'bg-blue-100 text-blue-800',
      PAID: 'bg-green-100 text-green-800',
      FAILED: 'bg-red-100 text-red-800',
      CANCELLED: 'bg-gray-100 text-gray-800',
    }
    return colors[status] || 'bg-gray-100 text-gray-800'
  }

  const openCreateBatch = () => {
    setBatchStep('select')
    setSelectedVendor(null)
    setPreview(null)
    setPreviewError(null)
    setBatchNote('')
  }

  const handleSelectVendor = (vendor: Vendor) => {
    setSelectedVendor(vendor)
    setBatchStep('preview')
    setPreview(null)
    setPreviewError(null)
  }

  useEffect(() => {
    fetchPreview()
  }, [selectedVendor, fetchPreview])

  const handleBackToVendorSelect = () => {
    setBatchStep('select')
    setSelectedVendor(null)
    setPreview(null)
    setPreviewError(null)
  }

  const handleConfirmPreview = () => {
    if (!preview || preview.bookingCount === 0) return
    setBatchStep('confirm')
  }

  const handleCreateBatch = async () => {
    if (!selectedVendor || !preview || preview.bookingCount === 0) return
    setCreating(true)
    try {
      const response = await fetch('/api/admin/payouts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vendorId: selectedVendor.user.id,
          bookingIds: preview.bookings.map((b) => b.id),
          note: batchNote || undefined,
        }),
      })
      const data = await response.json()
      if (!response.ok) {
        alert(data.error || 'Failed to create batch')
        return
      }
      setBatchStep('idle')
      setSelectedVendor(null)
      setPreview(null)
      setBatchNote('')
      await fetchPayouts()
    } catch (err) {
      alert('Failed to create batch')
      console.error(err)
    } finally {
      setCreating(false)
    }
  }

  const openMarkPaid = (payoutId: string) => {
    setPayPayoutId(payoutId)
    setPayReference('')
    setPayError(null)
  }

  const handleMarkPaidConfirm = async () => {
    if (!payPayoutId) return
    if (!payReference.trim()) {
      setPayError('Payment reference is required')
      return
    }
    setPaying(true)
    try {
      const response = await fetch(`/api/admin/payouts/${payPayoutId}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference: payReference.trim() }),
      })
      const data = await response.json()
      if (!response.ok) {
        setPayError(data.error || 'Failed to mark as paid')
        return
      }
      setPayPayoutId(null)
      setPayReference('')
      setPayError(null)
      await fetchPayouts()
    } catch (err) {
      setPayError('Failed to mark as paid')
      console.error(err)
    } finally {
      setPaying(false)
    }
  }

  const handleUpdateStatus = async (payoutId: string, status: string) => {
    try {
      const response = await fetch(`/api/vendor/payouts/${payoutId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      if (response.ok) {
        await fetchPayouts()
      } else {
        const data = await response.json()
        alert(data.error || 'Failed to update payout')
      }
    } catch (err) {
      console.error('Error updating payout:', err)
      alert('Failed to update payout')
    }
  }

  if (loading && payouts.length === 0) {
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
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0 9 9 0 0118 0z" />
              </svg>
            }
            title="Error Loading Payouts"
            description={error}
          >
            <Button onClick={fetchPayouts} variant="primary">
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
        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-8">
          <div>
            <h1 className="text-3xl font-bold text-deep-navy">Vendor Payouts</h1>
            <p className="text-slate-600 mt-1">Preview eligible bookings, create payout batches, and mark batches paid.</p>
          </div>
          <Button
            variant="primary"
            onClick={openCreateBatch}
            disabled={creating}
            className="mt-4 sm:mt-0"
          >
            {creating ? 'Creating batch...' : 'Create batch'}
          </Button>
        </div>

        {/* Filters */}
        <Card variant="elevated" className="mb-6">
          <CardContent className="p-4">
            <div className="flex flex-col sm:flex-row gap-4">
              <select
                value={filters.status}
                onChange={(e) => setFilters(prev => ({ ...prev, status: e.target.value }))}
                className="px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-royal-blue focus:border-transparent"
              >
                <option value="">All Statuses</option>
                <option value="PENDING">Pending</option>
                <option value="PROCESSING">Processing</option>
                <option value="PAID">Paid</option>
                <option value="FAILED">Failed</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
              <select
                value={filters.vendorId}
                onChange={(e) => setFilters(prev => ({ ...prev, vendorId: e.target.value }))}
                className="px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-royal-blue focus:border-transparent"
              >
                <option value="">All Vendors</option>
                {vendors.map(vendor => (
                  <option key={vendor.id} value={vendor.user.id}>
                    {vendor.name} ({vendor.user.email})
                  </option>
                ))}
              </select>
            </div>
          </CardContent>
        </Card>

        {/* Payouts list */}
        <Card variant="elevated">
          <CardContent className="p-0">
            {payouts.length === 0 ? (
              <EmptyState
                icon={
                  <svg className="w-12 h-12 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6m5 4h6" />
                  </svg>
                }
                title="No Payouts Found"
                description="No payouts match your current filters."
              />
            ) : (
              <>
                {/* Mobile card view */}
                <div className="block md:hidden divide-y divide-gray-200">
                  {payouts.map((payout) => (
                    <div key={payout.id} className="p-4 space-y-3">
                      <div className="flex justify-between items-start">
                        <div>
                          <p className="font-medium text-gray-900">
                            {payout.vendor.profile?.firstName || payout.vendor.email}
                          </p>
                          <p className="text-sm text-gray-500">{payout.store.name}</p>
                        </div>
                        <span className={`inline-flex px-2 py-1 text-xs font-medium rounded-full ${getStatusBadge(payout.status)}`}>
                          {payout.status}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-sm">
                        <div>
                          <span className="text-gray-500">Amount:</span>
                          <span className="ml-1 font-medium">{formatCurrency(payout.amount)}</span>
                        </div>
                        <div>
                          <span className="text-gray-500">Bookings:</span>
                          <span className="ml-1 font-medium">{payout.bookingIds ? payout.bookingIds.length : payout.itemCount ?? 0}</span>
                        </div>
                      </div>
                      {payout.reference && (
                        <div className="text-sm text-slate-500">
                          <span className="text-gray-500">Reference:</span> <span className="ml-1">{payout.reference}</span>
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2 pt-2">
                        {payout.status === 'PENDING' && (
                          <>
                            <button
                              onClick={() => handleUpdateStatus(payout.id, 'PROCESSING')}
                              className="px-3 py-1.5 text-xs bg-blue-50 text-blue-700 rounded hover:bg-blue-100 min-h-[44px]"
                            >
                              Process
                            </button>
                            <button
                              onClick={() => openMarkPaid(payout.id)}
                              className="px-3 py-1.5 text-xs bg-green-50 text-green-700 rounded hover:bg-green-100 min-h-[44px]"
                            >
                              Mark paid
                            </button>
                          </>
                        )}
                        {payout.status === 'PROCESSING' && (
                          <button
                            onClick={() => openMarkPaid(payout.id)}
                            className="px-3 py-1.5 text-xs bg-green-50 text-green-700 rounded hover:bg-green-100 min-h-[44px]"
                          >
                            Mark paid
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop table view */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-slate-50 border-b border-slate-200">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Vendor</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Store</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Amount</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Bookings</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Status</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Reference</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-slate-500 uppercase tracking-wider">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {payouts.map((payout) => (
                        <tr key={payout.id} className="hover:bg-slate-50">
                          <td className="px-6 py-4 whitespace-nowrap">
                            <div>
                              <p className="font-medium text-deep-navy">
                                {payout.vendor.profile?.firstName || payout.vendor.email}
                              </p>
                            </div>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                            {payout.store.name}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <p className="font-medium text-deep-navy">{formatCurrency(payout.amount)}</p>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                            {payout.bookingIds ? payout.bookingIds.length : payout.itemCount ?? 0}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <Badge className={getStatusBadge(payout.status)}>
                              {payout.status}
                            </Badge>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-slate-600">
                            {payout.reference || <span className="text-slate-300">—</span>}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <div className="flex gap-2">
                              {payout.status === 'PENDING' && (
                                <Button size="sm" variant="outline" onClick={() => handleUpdateStatus(payout.id, 'PROCESSING')}>
                                  Process
                                </Button>
                              )}
                              {(payout.status === 'PENDING' || payout.status === 'PROCESSING') && (
                                <Button size="sm" variant="outline" onClick={() => openMarkPaid(payout.id)}>
                                  Mark paid
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* Create batch modal: step 1 select vendor */}
        {batchStep === 'select' && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={e => { if (e.target === e.currentTarget) setBatchStep('idle') }}>
            <Card variant="elevated" className="w-full max-w-md max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <CardHeader>
                <h2 className="text-xl font-bold text-deep-navy">Create payout batch</h2>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-slate-600">Select the vendor whose eligible bookings will be previewed and batched.</p>
                <div className="space-y-2">
                  <label className="block text-sm font-medium text-slate-700">Vendor</label>
                  <select
                    value={selectedVendor?.id ?? ''}
                    onChange={(e) => {
                      const v = vendors.find(x => x.id === e.target.value)
                      if (v) handleSelectVendor(v)
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-royal-blue focus:border-transparent"
                  >
                    <option value="">Select a vendor</option>
                    {vendors.map(vendor => (
                      <option key={vendor.id} value={vendor.id}>{vendor.name} ({vendor.user.email})</option>
                    ))}
                  </select>
                </div>
                <div className="flex gap-3 pt-6">
                  <Button variant="outline" onClick={() => setBatchStep('idle')} className="flex-1">Cancel</Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* Create batch modal: step 2 preview eligible bookings + per-vendor total */}
        {batchStep === 'preview' && selectedVendor && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={e => { if (e.target === e.currentTarget) setBatchStep('select') }}>
            <Card variant="elevated" className="w-full max-w-md max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <CardHeader>
                <h2 className="text-xl font-bold text-deep-navy">Preview eligible bookings</h2>
                <p className="text-sm text-slate-600">{selectedVendor.name}</p>
              </CardHeader>
              <CardContent className="space-y-4">
                {previewError && (
                  <div className="p-3 rounded-lg bg-rose-50 text-rose-700 text-sm">{previewError}</div>
                )}
                {!preview && !previewError && (
                  <div className="h-32 flex items-center justify-center text-slate-400">Loading eligible bookings…</div>
                )}
                {preview && (
                  <>
                    <div className="space-y-2">
                      <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Eligible bookings</span>
                      {preview.bookings.map((b) => (
                        <div key={b.id} className="flex items-center justify-between px-3 py-2 border border-slate-200 rounded-lg">
                          <div>
                            <p className="text-sm font-medium text-slate-900">{b.id}</p>
                            <p className="text-xs text-slate-500">{b.storeId}</p>
                          </div>
                          <span className="font-medium">{formatCurrency(b.amount)}</span>
                        </div>
                      ))}
                    </div>
                    <div className="p-4 rounded-xl border border-slate-200 bg-slate-50">
                      <div className="flex justify-between items-baseline mb-1">
                        <span className="text-sm font-medium text-slate-600">Per-vendor total</span>
                        <span className="text-xl font-bold text-deep-navy">{formatCurrency(preview.total)}</span>
                      </div>
                      <p className="text-xs text-slate-500">{preview.bookingCount} booking{preview.bookingCount === 1 ? '' : 's'} • {preview.totalPesewas} pesewas</p>
                    </div>
                    {preview.bookingCount === 0 && (
                      <div className="p-4 rounded-lg border border-slate-200 bg-slate-50 text-sm text-slate-600 text-center">
                        No payout-eligible bookings for this vendor.
                      </div>
                    )}
                    <div className="flex gap-3 pt-6">
                      <Button variant="outline" onClick={handleBackToVendorSelect} className="flex-1">Back</Button>
                      <Button
                        variant="primary"
                        onClick={handleConfirmPreview}
                        disabled={preview.bookingCount === 0}
                        className="flex-1"
                      >
                        Confirm bookings
                      </Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* Create batch modal: step 3 confirm */}
        {batchStep === 'confirm' && preview && selectedVendor && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={e => { if (e.target === e.currentTarget) setBatchStep('preview') }}>
            <Card variant="elevated" className="w-full max-w-md max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <CardHeader>
                <h2 className="text-xl font-bold text-deep-navy">Confirm batch</h2>
                <p className="text-sm text-slate-600">{selectedVendor.name}</p>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Bookings to pay out</span>
                  {preview.bookings.map((b) => (
                    <div key={b.id} className="flex items-center justify-between px-3 py-2 border border-slate-200 rounded-lg">
                      <p className="text-sm text-slate-900">{b.id}</p>
                      <span className="font-medium">{formatCurrency(b.amount)}</span>
                    </div>
                  ))}
                </div>
                <div className="p-4 rounded-xl border border-slate-200 bg-slate-50">
                  <div className="flex justify-between items-baseline">
                    <span className="text-sm font-medium text-slate-600">Total payout</span>
                    <span className="text-xl font-bold text-deep-navy">{formatCurrency(preview.total)}</span>
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Note (optional)</label>
                  <Textarea
                    value={batchNote}
                    onChange={(e) => setBatchNote(e.target.value)}
                    placeholder="Batch note"
                    rows={2}
                    className="w-full"
                  />
                </div>
                <div className="flex gap-3 pt-6">
                  <Button variant="outline" onClick={() => setBatchStep('preview')} className="flex-1">Back</Button>
                  <Button
                    variant="primary"
                    onClick={handleCreateBatch}
                    disabled={creating}
                    className="flex-1"
                  >
                    {creating ? 'Creating batch…' : 'Create batch'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* Mark paid modal: confirm step with required payment reference */}
        {payPayoutId && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={e => { if (e.target === e.currentTarget) setPayPayoutId(null) }}>
            <Card variant="elevated" className="w-full max-w-md" onClick={e => e.stopPropagation()}>
              <CardHeader>
                <h2 className="text-xl font-bold text-deep-navy">Mark payout as paid</h2>
              </CardHeader>
              <CardContent className="space-y-4">
                {payError && (
                  <div className="p-3 rounded-lg bg-rose-50 text-rose-700 text-sm">{payError}</div>
                )}
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Payment reference <span className="text-rose-600">*</span></label>
                  <Input
                    value={payReference}
                    onChange={(e) => { setPayReference(e.target.value); setPayError(null) }}
                    placeholder="e.g. MM-REF-123"
                    error={payError ? 'Reference is required' : undefined}
                    disabled={paying}
                  />
                  <p className="text-xs text-slate-500">Enter the payment reference (mobile money / transfer reference).</p>
                </div>
                <div className="flex gap-3 pt-6">
                  <Button variant="outline" onClick={() => setPayPayoutId(null)} className="flex-1">Cancel</Button>
                  <Button
                    variant="primary"
                    onClick={handleMarkPaidConfirm}
                    disabled={paying || !payReference.trim()}
                    className="flex-1"
                  >
                    {paying ? 'Marking paid…' : 'Confirm & mark paid'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </div>
  )
}
