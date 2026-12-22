'use client'

import { useState, useEffect } from 'react'
import { Card, CardContent, CardHeader } from '@/components/Card'
import { Button } from '@/components/Button'
import { Input } from '@/components/Input'
import { Textarea } from '@/components/Textarea'
import { Skeleton } from '@/components/Skeleton'

interface AddBookingModalProps {
  open: boolean
  onClose: () => void
  onSuccess: () => void
}

interface Service {
  id: string
  title: string
  startingPrice: number
  durationMins: number
}

export function AddBookingModal({ open, onClose, onSuccess }: AddBookingModalProps) {
  const [services, setServices] = useState<Service[]>([])
  const [loadingServices, setLoadingServices] = useState(true)
  const [selectedServiceId, setSelectedServiceId] = useState('')
  const [guestName, setGuestName] = useState('')
  const [guestPhone, setGuestPhone] = useState('')
  const [guestEmail, setGuestEmail] = useState('')
  const [source, setSource] = useState<'WALK_IN' | 'WHATSAPP'>('WALK_IN')
  const [startAt, setStartAt] = useState('')
  const [notes, setNotes] = useState('')
  const [amountPaidOffline, setAmountPaidOffline] = useState(0)
  const [override, setOverride] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [showOverrideConfirm, setShowOverrideConfirm] = useState(false)

  useEffect(() => {
    if (open) {
      fetchServices()
      resetForm()
    }
  }, [open])

  const fetchServices = async () => {
    try {
      const res = await fetch('/api/vendor/services?limit=100&status=PUBLISHED')
      if (res.ok) {
        const data = await res.json()
        setServices(data.services || [])
      }
    } catch (err) {
      console.error('Error fetching services:', err)
    } finally {
      setLoadingServices(false)
    }
  }

  const resetForm = () => {
    setSelectedServiceId('')
    setGuestName('')
    setGuestPhone('')
    setGuestEmail('')
    setSource('WALK_IN')
    setStartAt('')
    setNotes('')
    setAmountPaidOffline(0)
    setOverride(false)
    setError('')
    setShowOverrideConfirm(false)

    const now = new Date()
    now.setMinutes(now.getMinutes() + 30 - (now.getMinutes() % 30))
    setStartAt(now.toISOString().slice(0, 16))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedServiceId || !guestName.trim() || !guestPhone.trim() || !startAt) {
      setError('Please fill in all required fields')
      return
    }

    setSubmitting(true)
    setError('')

    try {
      const res = await fetch('/api/vendor/bookings/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serviceId: selectedServiceId,
          startAt,
          guestName: guestName.trim(),
          guestPhone: guestPhone.trim(),
          guestEmail: guestEmail.trim() || null,
          source,
          notes: notes.trim() || undefined,
          amountPaidOffline,
          override,
        }),
      })

      if (res.ok) {
        onSuccess()
        onClose()
      } else {
        const data = await res.json()
        if (data.error?.includes('already exists') && !override) {
          setShowOverrideConfirm(true)
        } else {
          setError(data.error || 'Failed to create booking')
        }
      }
    } catch (err) {
      console.error('Error creating booking:', err)
      setError('An error occurred')
    } finally {
      setSubmitting(false)
    }
  }

  const handleOverrideConfirm = async () => {
    setOverride(true)
    setShowOverrideConfirm(false)
    // Create a synthetic form event to trigger handleSubmit
    const form = document.querySelector('form')
    if (form) {
      form.requestSubmit()
    }
  }

  if (!open) return null

  const selectedService = services.find(s => s.id === selectedServiceId)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" onClick={onClose}>
      <Card className="w-full max-w-2xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <CardHeader className="border-b border-slate-200">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold text-slate-900">Add Manual Booking</h3>
            <Button variant="ghost" size="sm" onClick={onClose}>
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-6">
          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-xl text-sm mb-4">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-2">Service</label>
              {loadingServices ? (
                <div className="w-full">
                  <Skeleton className="h-12 w-full rounded-xl" />
                </div>
              ) : (
                <select
                  value={selectedServiceId}
                  onChange={(e) => setSelectedServiceId(e.target.value)}
                  className="w-full px-4 py-3 border border-slate-200 rounded-2xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-royal-blue"
                  required
                >
                  <option value="">Select a service</option>
                  {services.map((service) => (
                    <option key={service.id} value={service.id}>
                      {service.title} — GH₵{service.startingPrice.toFixed(2)} ({service.durationMins} min)
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-2">Date & Time</label>
              <input
                type="datetime-local"
                value={startAt}
                onChange={(e) => setStartAt(e.target.value)}
                className="w-full px-4 py-3 border border-slate-200 rounded-2xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-royal-blue"
                required
                min={new Date().toISOString().slice(0, 16)}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Guest Name"
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="John Doe"
                required
              />
              <Input
                label="Phone"
                value={guestPhone}
                onChange={(e) => setGuestPhone(e.target.value)}
                placeholder="+233 XX XXX XXXX"
                type="tel"
                required
              />
            </div>

            <Input
              label="Email (optional)"
              value={guestEmail}
              onChange={(e) => setGuestEmail(e.target.value)}
              placeholder="john@example.com"
              type="email"
            />

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-2">Source</label>
              <div className="flex gap-4">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    value="WALK_IN"
                    checked={source === 'WALK_IN'}
                    onChange={(e) => setSource(e.target.value as 'WALK_IN' | 'WHATSAPP')}
                    className="w-4 h-4 text-royal-blue border-slate-300 focus:ring-royal-blue"
                  />
                  <span className="text-sm text-slate-700">Walk-in</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    value="WHATSAPP"
                    checked={source === 'WHATSAPP'}
                    onChange={(e) => setSource(e.target.value as 'WALK_IN' | 'WHATSAPP')}
                    className="w-4 h-4 text-royal-blue border-slate-300 focus:ring-royal-blue"
                  />
                  <span className="text-sm text-slate-700">WhatsApp</span>
                </label>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-2">
                Amount Paid Offline (GH₵)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                max={selectedService?.startingPrice || 10000}
                value={amountPaidOffline}
                onChange={(e) => setAmountPaidOffline(parseFloat(e.target.value) || 0)}
                className="w-full px-4 py-3 border border-slate-200 rounded-2xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-royal-blue"
              />
            </div>

            <Textarea
              label="Notes (optional)"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Any additional notes..."
              rows={3}
            />

            {showOverrideConfirm && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                <p className="text-sm text-amber-800">
                  A slot or booking already exists for this time range. Check the box below to override and create
                  the booking anyway.
                </p>
                <label className="flex items-center gap-2 mt-2 cursor-pointer">
                  <input
                    type="checkbox"
                    onChange={(e) => setOverride(e.target.checked)}
                    className="w-4 h-4 text-royal-blue border-slate-300 rounded focus:ring-royal-blue"
                  />
                  <span className="text-sm text-slate-700">I confirm I want to override the time conflict</span>
                </label>
              </div>
            )}

            <div className="flex gap-3 pt-4">
              <Button type="button" variant="outline" onClick={onClose} className="flex-1" disabled={submitting}>
                Cancel
              </Button>
              <Button type="submit" variant="gradient" className="flex-1" loading={submitting}>
                Create Booking
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}