'use client'

import { useState, useEffect, useCallback } from 'react'
import { Card, CardContent, CardHeader } from '@/components/Card'
import { Button } from '@/components/Button'
import { Input } from '@/components/Input'
import { Badge } from '@/components/Badge'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton } from '@/components/Skeleton'
import ImageUpload from '@/components/ImageUpload'
import Link from 'next/link'
import { MdDragIndicator, MdDelete, MdArrowUpward, MdArrowDownward } from 'react-icons/md'

interface PortfolioItem {
  id: string
  storeId: string
  serviceId: string | null
  imageUrl: string
  caption: string | null
  sortOrder: number
  createdAt: string
}

export default function VendorPortfolioPage() {
  const [storeId, setStoreId] = useState<string | null>(null)
  const [items, setItems] = useState<PortfolioItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [caption, setCaption] = useState('')
  const [imageUrl, setImageUrl] = useState('')
  const [serviceId, setServiceId] = useState('')
  const [services, setServices] = useState<Array<{ id: string; title: string }>>([])
  const [formError, setFormError] = useState<string | null>(null)

  const loadStore = useCallback(async () => {
    try {
      const res = await fetch('/api/store')
      if (!res.ok) throw new Error('Failed to load store')
      const data = await res.json()
      setStoreId(data?.store?.id ?? null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load store')
    }
  }, [])

  const loadItems = useCallback(async (sid: string) => {
    try {
      const res = await fetch(`/api/provider-portfolio?storeId=${sid}`)
      if (!res.ok) throw new Error('Failed to load portfolio')
      const data = await res.json()
      setItems(data.items || [])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load portfolio')
    }
  }, [])

  useEffect(() => {
    ;(async () => {
      setLoading(true)
      await loadStore()
      setLoading(false)
    })()
  }, [loadStore])

  useEffect(() => {
    if (storeId) loadItems(storeId)
  }, [storeId, loadItems])

  useEffect(() => {
    if (!storeId) return
    fetch(`/api/vendor/services?storeId=${storeId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setServices(data?.services || []))
      .catch(() => setServices([]))
  }, [storeId])

  const refresh = async () => {
    if (storeId) await loadItems(storeId)
  }

  const handleAdd = async () => {
    if (!storeId) return
    if (!imageUrl.trim()) {
      setFormError('Please add an image first.')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      const res = await fetch('/api/provider-portfolio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeId,
          serviceId: serviceId || null,
          imageUrl: imageUrl.trim(),
          caption: caption.trim() || null,
          sortOrder: items.length,
        }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        throw new Error(d.error || 'Failed to add portfolio item')
      }
      setCaption('')
      setImageUrl('')
      setServiceId('')
      await refresh()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Failed to add portfolio item')
    } finally {
      setSaving(false)
    }
  }

  const patchOrder = async (next: PortfolioItem[]) => {
    setSaving(true)
    setFormError(null)
    try {
      await Promise.all(
        next.map((item, index) =>
          fetch(`/api/provider-portfolio/${item.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sortOrder: index }),
          }).catch(() => null)
        )
      )
      setItems(next)
    } finally {
      setSaving(false)
    }
  }

  const move = (index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= items.length) return
    const next = [...items]
    ;[next[index], next[target]] = [next[target], next[index]]
    void patchOrder(next)
  }

  const handleRemove = async (id: string) => {
    setSaving(true)
    setFormError(null)
    try {
      const res = await fetch(`/api/provider-portfolio/${id}`, { method: 'DELETE' })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        throw new Error(d.error || 'Failed to remove portfolio item')
      }
      setItems((prev) => prev.filter((i) => i.id !== id))
      await Promise.all(items.filter((i) => i.id !== id).map((i, index) =>
        fetch(`/api/provider-portfolio/${i.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sortOrder: index }),
        }).catch(() => null)
      ))
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Failed to remove portfolio item')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 py-8">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-4">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-40 w-full" />
        </div>
      </div>
    )
  }

  if (error && !storeId) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <Card className="max-w-md w-full text-center">
          <CardContent className="py-12">
            <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">Unable to load portfolio</h2>
            <p className="text-slate-600 mb-6">{error}</p>
            <Button variant="primary" onClick={() => window.location.reload()}>Try Again</Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (!storeId) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <Card className="max-w-md w-full text-center">
          <CardContent className="py-12">
            <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">No store found</h2>
            <p className="text-slate-600">Create a store before managing your portfolio.</p>
            <Link href="/dashboard/vendor/store" className="mt-4 inline-block">
              <Button variant="primary">Set Up Store</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-[#0F1F3D]">Provider Portfolio</h1>
            <p className="text-slate-600">Add, reorder and remove portfolio items shown on your service and vendor pages.</p>
          </div>
          <Link href="/bookings">
            <Button variant="outline" size="sm">Back to Dashboard</Button>
          </Link>
        </div>

        {formError && (
          <div className="mb-4 p-3 bg-red-50 text-red-600 rounded-lg text-sm">{formError}</div>
        )}

        <Card className="mb-6">
          <CardHeader>
            <h2 className="text-lg font-semibold text-[#0F1F3D]">Add Portfolio Item</h2>
          </CardHeader>
          <CardContent className="space-y-4">
            <ImageUpload
              value={imageUrl ? [imageUrl] : []}
              onChange={(urls) => setImageUrl(urls[0] || '')}
              folder="services"
              maxFiles={1}
              maxSizeMB={5}
              label="Image"
              hint="Upload a portfolio image (JPG, PNG, WebP up to 5MB)."
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-2">Caption (optional)</label>
                <Input
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="e.g., Completed kitchen install"
                  maxLength={200}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-2">Related service (optional)</label>
                <select
                  value={serviceId}
                  onChange={(e) => setServiceId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-royal-blue/50"
                >
                  <option value="">All services (store portfolio)</option>
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>{s.title}</option>
                  ))}
                </select>
              </div>
            </div>
            <Button onClick={handleAdd} disabled={saving || !imageUrl.trim()}>
              {saving ? 'Saving...' : 'Add to Portfolio'}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-[#0F1F3D]">Portfolio Items ({items.length})</h2>
              {saving && <Badge variant="info" size="sm">Saving...</Badge>}
            </div>
          </CardHeader>
          <CardContent>
            {items.length === 0 ? (
              <EmptyState
                icon={<span className="text-slate-400">🖼️</span>}
                title="No portfolio items yet"
                description="Add your first image to showcase your work on the public gallery."
              />
            ) : (
              <div className="space-y-3">
                {items.map((item, index) => (
                  <div key={item.id} className="flex items-center gap-3 p-3 border border-slate-200 rounded-lg">
                    <MdDragIndicator className="text-slate-300 flex-shrink-0" />
                    <div className="relative w-16 h-16 rounded-lg overflow-hidden bg-slate-100 flex-shrink-0">
                      <img src={item.imageUrl} alt={item.caption || 'Portfolio item'} className="object-cover w-full h-full" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-[#0F1F3D] truncate">{item.caption || 'No caption'}</p>
                      <p className="text-xs text-slate-500 truncate">{item.imageUrl}</p>
                    </div>
                    <div className="flex gap-1 flex-shrink-0">
                      <Button variant="outline" size="sm" onClick={() => move(index, -1)} disabled={index === 0 || saving} aria-label="Move up">
                        <MdArrowUpward />
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => move(index, 1)} disabled={index === items.length - 1 || saving} aria-label="Move down">
                        <MdArrowDownward />
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => handleRemove(item.id)} disabled={saving} aria-label="Remove">
                        <MdDelete className="text-rose-600" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}