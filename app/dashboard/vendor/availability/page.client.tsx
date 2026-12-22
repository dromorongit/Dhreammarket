'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent, CardHeader } from '@/components/Card'
import { Button } from '@/components/Button'
import { Input } from '@/components/Input'
import { Badge } from '@/components/Badge'

interface Service {
  id: string
  title: string
}

interface AvailabilityRule {
  id: string
  serviceId: string
  dayOfWeek: number
  startTime: string
  endTime: string
  isActive: boolean
}

interface BlockedDate {
  id: string
  serviceId: string
  date: string
  reason: string | null
  isRecurring: boolean
  cancelledSlots?: string[]
  conflictSlots?: string[]
}

interface TimeRange {
  startTime: string
  endTime: string
}

const DAYS = [
  { key: 'mon', label: 'Monday', dayOfWeek: 1 },
  { key: 'tue', label: 'Tuesday', dayOfWeek: 2 },
  { key: 'wed', label: 'Wednesday', dayOfWeek: 3 },
  { key: 'thu', label: 'Thursday', dayOfWeek: 4 },
  { key: 'fri', label: 'Friday', dayOfWeek: 5 },
  { key: 'sat', label: 'Saturday', dayOfWeek: 6 },
  { key: 'sun', label: 'Sunday', dayOfWeek: 0 },
] as const

const toMinutes = (time: string): number => {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

export default function VendorAvailabilityPageClient() {
  const router = useRouter()
  const [services, setServices] = useState<Service[]>([])
  const [selectedServiceId, setSelectedServiceId] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [info, setInfo] = useState<string | null>(null)

  const [rules, setRules] = useState<Map<number, TimeRange[]>>(new Map())
  const [draftRanges, setDraftRanges] = useState<Record<number, TimeRange[]>>({})
  const [draftForm, setDraftForm] = useState<Record<number, { startTime: string; endTime: string }>>({})

  const [blockedDates, setBlockedDates] = useState<BlockedDate[]>([])
  const [blockedDateForm, setBlockedDateForm] = useState({ date: '', reason: '' })
  const [blocking, setBlocking] = useState(false)

  const clearError = (key: string) => {
    setErrors(prev => {
      const { [key]: _removed, ...rest } = prev
      return rest
    })
  }

  const fetchServices = useCallback(async () => {
    try {
      const response = await fetch('/api/vendor/services')
      if (response.ok) {
        const data = await response.json()
        setServices((data.services || []).filter((s: Service) => Boolean(s.title)))
      }
    } catch (error) {
      console.error('Error fetching services:', error)
    }
  }, [])

  const fetchRules = useCallback(async (serviceId: string) => {
    try {
      const response = await fetch(`/api/vendor/services/availability-rules?serviceId=${serviceId}&limit=50`)
      if (!response.ok) return
      const data = await response.json()
      const map = new Map<number, TimeRange[]>()
      DAYS.forEach(day => map.set(day.dayOfWeek, []))
      ;(data.rules || []).forEach((rule: AvailabilityRule) => {
        const arr = map.get(rule.dayOfWeek) || []
        arr.push({ startTime: rule.startTime, endTime: rule.endTime })
      })
      setRules(map)
    } catch (error) {
      console.error('Error fetching availability rules:', error)
    }
  }, [])

  const fetchBlockedDates = useCallback(async (serviceId: string) => {
    try {
      const response = await fetch(`/api/vendor/services/blocked-dates?serviceId=${serviceId}&limit=50`)
      if (!response.ok) return
      const data = await response.json()
      setBlockedDates(data.blockedDates || [])
    } catch (error) {
      console.error('Error fetching blocked dates:', error)
    }
  }, [])

  useEffect(() => {
    fetchServices()
  }, [fetchServices])

  useEffect(() => {
    if (!selectedServiceId) {
      setRules(new Map())
      setBlockedDates([])
      return
    }
    fetchRules(selectedServiceId)
    fetchBlockedDates(selectedServiceId)
  }, [selectedServiceId, fetchRules, fetchBlockedDates])

  const addDraftRange = (dayOfWeek: number) => {
    const df = draftForm[dayOfWeek]
    if (!df || !df.startTime || !df.endTime) {
      setErrors(prev => ({ ...prev, range: 'Enter both start and end times' }))
      return
    }
    if (toMinutes(df.startTime) >= toMinutes(df.endTime)) {
      setErrors(prev => ({ ...prev, range: 'Start time must be before end time' }))
      return
    }
    setDraftRanges(prev => ({
      ...prev,
      [dayOfWeek]: [...(prev[dayOfWeek] || []), { startTime: df.startTime, endTime: df.endTime }],
    }))
    setDraftForm(prev => ({ ...prev, [dayOfWeek]: { startTime: '', endTime: '' } }))
    clearError('range')
  }

  const removeDraftRange = (dayOfWeek: number, index: number) => {
    setDraftRanges(prev => {
      const next = { ...prev }
      const arr = [...(next[dayOfWeek] || [])]
      arr.splice(index, 1)
      next[dayOfWeek] = arr
      return next
    })
  }

  const copyDayToOthers = (dayOfWeek: number) => {
    const source = [...(rules.get(dayOfWeek) || []), ...(draftRanges[dayOfWeek] || [])]
    setDraftRanges(prev => {
      const next = { ...prev }
      DAYS.forEach(day => {
        if (day.dayOfWeek !== dayOfWeek) {
          next[day.dayOfWeek] = [...source]
        }
      })
      return next
    })
    setInfo('Day copied to all other days')
    setTimeout(() => setInfo(null), 3000)
  }

  const dayRanges = (dayOfWeek: number): TimeRange[] => [
    ...(rules.get(dayOfWeek) || []),
    ...(draftRanges[dayOfWeek] || []),
  ]

  const saveAllRules = async () => {
    if (!selectedServiceId) return
    setErrors({})
    setSaving(true)

    let saved = 0
    let cancelled = 0
    let conflict = 0
    let firstError: string | null = null

    for (const day of DAYS) {
      const ranges = draftRanges[day.dayOfWeek] || []
      for (const range of ranges) {
        try {
          const response = await fetch('/api/vendor/services/availability-rules', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              serviceId: selectedServiceId,
              dayOfWeek: day.dayOfWeek,
              startTime: range.startTime,
              endTime: range.endTime,
            }),
          })
          if (response.ok) {
            const data = await response.json()
            saved++
            cancelled += (data.cancelledSlots || []).length
            conflict += (data.conflictSlots || []).length
          } else {
            const error = await response.json()
            if (!firstError) firstError = error.error || 'Failed to save availability rule'
          }
        } catch (error) {
          if (!firstError) firstError = 'Failed to save availability rule'
        }
      }
    }

    setDraftRanges({})
    if (firstError) {
      setErrors({ save: firstError })
    } else {
      setInfo(
        `Saved ${saved} rule(s). ${cancelled} slot(s) cancelled, ${conflict} slot(s) conflict (already booked, kept).`
      )
      setTimeout(() => setInfo(null), 5000)
      await fetchRules(selectedServiceId)
    }
    setSaving(false)
  }

  const addBlockedDate = async () => {
    if (!selectedServiceId) return
    if (!blockedDateForm.date) {
      setErrors(prev => ({ ...prev, blocked: 'Select a date' }))
      return
    }
    setBlocking(true)
    setErrors({})
    try {
      const response = await fetch('/api/vendor/services/blocked-dates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serviceId: selectedServiceId,
          date: new Date(blockedDateForm.date + 'T00:00:00').toISOString(),
          reason: blockedDateForm.reason || undefined,
        }),
      })
      if (response.ok) {
        const data = await response.json()
        const cancelled = (data.cancelledSlots || []).length
        const conflict = (data.conflictSlots || []).length
        setInfo(
          `Date blocked. ${cancelled} slot(s) cancelled, ${conflict} slot(s) conflict (already booked, kept).`
        )
        setTimeout(() => setInfo(null), 5000)
        setBlockedDateForm({ date: '', reason: '' })
        await fetchBlockedDates(selectedServiceId)
      } else {
        const error = await response.json()
        setErrors(prev => ({ ...prev, blocked: error.error || 'Failed to block date' }))
      }
    } catch (error) {
      setErrors(prev => ({ ...prev, blocked: 'Failed to block date' }))
    } finally {
      setBlocking(false)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 py-8">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center">Loading...</div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-8">
          <button
            onClick={() => router.push('/dashboard/vendor/services')}
            className="text-blue-600 hover:text-blue-800 mb-4 inline-flex items-center"
          >
            ← Back to Services
          </button>
          <h1 className="text-3xl font-bold text-gray-900">Availability</h1>
          <p className="text-gray-600 mt-2">Manage weekly hours and blocked dates for your services</p>
        </div>

        <Card>
          <CardHeader>
            <h2 className="text-xl font-semibold text-gray-900">Select Service</h2>
          </CardHeader>
          <CardContent>
            <div>
              <label htmlFor="serviceId" className="block text-sm font-medium text-gray-700 mb-2">
                Service
              </label>
              <select
                id="serviceId"
                value={selectedServiceId}
                onChange={e => setSelectedServiceId(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
              >
                <option value="">Select a service...</option>
                {services.map(s => (
                  <option key={s.id} value={s.id}>{s.title}</option>
                ))}
              </select>
            </div>
          </CardContent>
        </Card>

        {!selectedServiceId && (
          <div className="text-center py-12 text-gray-500">
            Select a service to manage its availability.
          </div>
        )}

        {selectedServiceId && (
          <>
            <Card className="mb-8">
              <CardHeader>
                <h2 className="text-xl font-semibold text-gray-900">Weekly Hours</h2>
                <p className="text-sm text-gray-600">
                  Add time ranges for each day of the week. Copy a day to all other days with one click.
                </p>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                  {DAYS.map(day => (
                    <Card key={day.key} variant="outline" className="flex flex-col h-full">
                      <CardContent className="pb-2">
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-semibold text-gray-900">{day.label}</span>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => copyDayToOthers(day.dayOfWeek)}
                            disabled={saving}
                          >
                            Copy to others
                          </Button>
                        </div>
                        {dayRanges(day.dayOfWeek).length === 0 ? (
                          <p className="text-xs text-gray-400 text-center">No hours set</p>
                        ) : (
                          <div className="space-y-1">
                            {dayRanges(day.dayOfWeek).map((range, index) => (
                              <div
                                key={index}
                                className="flex items-center justify-between px-2 py-1 bg-slate-50 rounded border border-slate-100 text-sm"
                              >
                                <span>{range.startTime} – {range.endTime}</span>
                                {index >= (rules.get(day.dayOfWeek) || []).length && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => removeDraftRange(day.dayOfWeek, index)}
                                    className="p-1 text-rose-500 hover:bg-rose-50"
                                  >
                                    ×
                                  </Button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </CardContent>
                      <CardContent className="pt-1 pb-2 space-y-2">
                        <div className="grid grid-cols-2 gap-2">
                          <Input
                            id={`start-${day.key}`}
                            value={draftForm[day.dayOfWeek]?.startTime || ''}
                            onChange={e =>
                              setDraftForm(prev => ({
                                ...prev,
                                [day.dayOfWeek]: { ...(prev[day.dayOfWeek] || {}), startTime: e.target.value },
                              }))
                            }
                            placeholder="Start"
                          />
                          <Input
                            id={`end-${day.key}`}
                            value={draftForm[day.dayOfWeek]?.endTime || ''}
                            onChange={e =>
                              setDraftForm(prev => ({
                                ...prev,
                                [day.dayOfWeek]: { ...(prev[day.dayOfWeek] || {}), endTime: e.target.value },
                              }))
                            }
                            placeholder="End"
                          />
                        </div>
                        <Button
                          size="sm"
                          onClick={() => addDraftRange(day.dayOfWeek)}
                          disabled={saving}
                          className="w-full"
                        >
                          Add range
                        </Button>
                        {draftRanges[day.dayOfWeek]?.length > 0 && draftRanges[day.dayOfWeek]!.length > 0 && (
                          <div className="text-xs text-gray-500 text-center">
                            {draftRanges[day.dayOfWeek]!.length} new range(s)
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  ))}
                </div>
                <div className="mt-6 flex justify-end">
                  <Button
                    onClick={saveAllRules}
                    disabled={saving}
                    className="px-6"
                  >
                    {saving ? 'Saving...' : 'Save Availability Rules'}
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <h2 className="text-xl font-semibold text-gray-900">Blocked Dates</h2>
                <p className="text-sm text-gray-600">
                  Block specific dates (e.g. holidays). Booked slots on a blocked date are kept as conflicts.
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="blockedDate" className="block text-sm font-medium text-gray-700 mb-2">
                      Date
                    </label>
                    <Input
                      id="blockedDate"
                      name="blockedDate"
                      type="date"
                      value={blockedDateForm.date}
                      onChange={e => setBlockedDateForm({ ...blockedDateForm, date: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor="blockedReason" className="block text-sm font-medium text-gray-700 mb-2">
                      Reason
                    </label>
                    <Input
                      id="blockedReason"
                      name="blockedReason"
                      type="text"
                      value={blockedDateForm.reason}
                      onChange={e => setBlockedDateForm({ ...blockedDateForm, reason: e.target.value })}
                      placeholder="e.g., Public holiday"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <Button onClick={addBlockedDate} disabled={blocking}>
                    {blocking ? 'Blocking...' : 'Block Date'}
                  </Button>
                </div>
                {errors.blocked && <div className="text-red-600 text-sm">{errors.blocked}</div>}

                <div>
                  <h3 className="text-sm font-semibold text-gray-900 mb-2">Blocked dates for this service</h3>
                  {blockedDates.length === 0 ? (
                    <p className="text-sm text-gray-500">No blocked dates.</p>
                  ) : (
                    <div className="space-y-2">
                      {blockedDates.map(bd => (
                        <div
                          key={bd.id}
                          className="flex items-center justify-between px-3 py-2 bg-slate-50 rounded border border-slate-100"
                        >
                          <div>
                            <p className="text-sm font-medium text-gray-900">
                              {new Date(bd.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
                            </p>
                            {bd.reason && <p className="text-xs text-gray-600">{bd.reason}</p>}
                            {bd.isRecurring && (
                              <span className="text-xs text-blue-600">Recurring</span>
                            )}
                          </div>
                          <div className="text-right">
                            {(() => {
                              const cancelled = bd.cancelledSlots?.length || 0
                              const conflict = bd.conflictSlots?.length || 0
                              return (
                                <>
                                  {cancelled > 0 && (
                                    <Badge variant="info" size="sm">
                                      {cancelled} slot(s) cancelled
                                    </Badge>
                                  )}
                                  {conflict > 0 && (
                                    <Badge variant="warning" size="sm" className="ml-2">
                                      {conflict} conflict(s) kept
                                    </Badge>
                                  )}
                                </>
                              )
                            })()}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          </>
        )}

        {info && (
          <div className="mt-6 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-sm">
            {info}
          </div>
        )}
        {errors.save && (
          <div className="mt-6 p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-sm">
            {errors.save}
          </div>
        )}
      </div>
    </div>
  )
}
