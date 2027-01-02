'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter, useSearchParams, usePathname } from 'next/navigation'
import { Card, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Input } from '@/components/Input'
import { Badge } from '@/components/Badge'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton } from '@/components/Skeleton'
import { formatPrice } from '@/lib/currency'
import { getOptimizedCloudinaryUrl } from '@/lib/cloudinary-image'
import { getBlurDataURL } from '@/lib/image-utils'

type Step = 'slots' | 'details' | 'review' | 'payment'

interface Service {
  id: string
  slug: string
  title: string
  description: string | null
  startingPrice: number
  pricingType: string
  deliveryType: string
  locationType: string
  serviceArea: string | null
  travelFee: number
  durationMins: number
  bookingMode: string
  bookingEnabled: boolean
  thumbnail: string | null
  store: { id: string; name: string; slug: string; isVerified: boolean; logo: string | null }
}

interface Slot {
  slotId: string
  serviceId: string
  startAt: Date
  endAt: Date
  capacity: number
  bookedCount: number
  availableCount: number
  price: number
  currency: string
  isAvailable: boolean
}

interface PolicyPreview {
  serviceId: string
  serviceTitle: string
  slotId: string
  slotStartAt: string
  slotEndAt: string
  quantity: number
  price: string
  travelFee: string
  currency: string
  totalAmount: string
  deposit: { amount: string; type: string; depositPct: number }
  balanceDue: string
  policy: {
    cancelWindowHours: number
    cancelRefundPct: number
    lateCancelWindowHours: number
    lateCancelRefundPct: number
    noShowRefundPct: number
    providerNoShowRefundPct: number
    lateArrivalMins: number
    rescheduleWindowHours: number
    maxReschedules: number
  }
  cancellationTiers: Array<{
    action: string
    condition: string
    deadline: string
    refundPct: number
    description: string
  }>
  vendorResponseHours: number
}

function formatSlotTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Accra' })
}

function formatSlotDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Accra' })
}

function isSameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString()
}

function addressMatchesServiceArea(address: string, serviceArea: string | null): boolean {
  if (!serviceArea || !serviceArea.trim()) return true
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim()
  const a = normalize(address)
  const area = normalize(serviceArea)
  if (!a || !area) return true
  // Match any known area token (split on commas/ands) present in the address.
  const tokens = area.split(/[,/]| and /).map((t) => t.trim()).filter((t) => t.length > 2)
  if (tokens.length === 0) return true
  return tokens.some((token) => a.includes(token))
}

export default function BookingFlowClient({ initialServiceId }: { initialServiceId?: string }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const pathname = usePathname()

  const [step, setStep] = useState<Step>('slots')
  const [service, setService] = useState<Service | null>(null)
  const [serviceLoading, setServiceLoading] = useState(true)
  const [slots, setSlots] = useState<Slot[]>([])
  const [slotsLoading, setSlotsLoading] = useState(false)
  const [selectedDate, setSelectedDate] = useState<Date | null>(null)
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null)
  const [selectedDateIso, setSelectedDateIso] = useState<string | null>(null)
  const [address, setAddress] = useState('')
  const [addressError, setAddressError] = useState<string | null>(null)
  const [policy, setPolicy] = useState<PolicyPreview | null>(null)
  const [policyLoading, setPolicyLoading] = useState(false)
  const [acceptTerms, setAcceptTerms] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [sourceProductId, setSourceProductId] = useState<string | null>(null)

  const dateOptions: Date[] = []
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  for (let i = 0; i < 14; i++) {
    const d = new Date(today)
    d.setDate(today.getDate() + i)
    dateOptions.push(d)
  }

  const fetchService = useCallback(async (id: string) => {
    setServiceLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/services/${id}`)
      if (!res.ok) throw new Error('Service not found')
      const data = await res.json()
      setService(data.service)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load service')
    } finally {
      setServiceLoading(false)
    }
  }, [])

  const fetchSlots = useCallback(async (serviceId: string, date: Date) => {
    const from = new Date(date)
    from.setHours(0, 0, 0, 0)
    const to = new Date(date)
    to.setHours(23, 59, 59, 999)
    setSlotsLoading(true)
    try {
      const res = await fetch(`/api/booking-slots/availability?serviceId=${serviceId}&fromDate=${from.toISOString()}&toDate=${to.toISOString()}`)
      if (!res.ok) throw new Error('Failed to load slots')
      const data = await res.json()
      setSlots((data.slots || []).filter((s: Slot) => s.isAvailable))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load time slots')
      setSlots([])
    } finally {
      setSlotsLoading(false)
    }
  }, [])

  const fetchPolicy = useCallback(async (slotId: string, serviceId: string) => {
    setPolicyLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/services/${serviceId}/policy-preview?slotId=${slotId}&quantity=1`)
      if (!res.ok) throw new Error('Failed to load pricing')
      const data = await res.json()
      setPolicy(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pricing details')
    } finally {
      setPolicyLoading(false)
    }
  }, [])

  useEffect(() => {
    const id = initialServiceId ?? searchParams?.get('serviceId') ?? undefined
    const ref = searchParams?.get('ref')
    const parsed = ref && ref.startsWith('product:') ? ref.slice('product:'.length) : null
    setSourceProductId(parsed)
    if (id) {
      fetchService(id)
    }
  }, [initialServiceId, searchParams?.get('serviceId'), searchParams?.get('ref'), fetchService])

  useEffect(() => {
    if (service && selectedDate) {
      fetchSlots(service.id, selectedDate)
    }
  }, [service, selectedDate, fetchSlots])

  const handleSelectDate = (date: Date) => {
    setSelectedDate(date)
    setSelectedSlot(null)
    setSelectedDateIso(null)
    setPolicy(null)
    setAddress('')
    setAddressError(null)
    setStep('slots')
  }

  const handleSelectSlot = (slot: Slot) => {
    setSelectedSlot(slot)
    setSelectedDateIso(slot.startAt.toISOString())
    setStep('details')
  }

  const handleContinueToReview = () => {
    if (service?.locationType === 'AT_CUSTOMER') {
      if (!address.trim()) {
        setAddressError('Please enter your address')
        return
      }
      if (!addressMatchesServiceArea(address, service.serviceArea)) {
        setAddressError(`This service covers: ${service.serviceArea}. Please enter an address within the service area.`)
        return
      }
      setAddressError(null)
    }
    if (!selectedSlot) {
      setError('Please select a time slot')
      return
    }
    setStep('review')
    fetchPolicy(selectedSlot!.slotId, service!.id)
  }

  const handleCreateBooking = async () => {
    if (!selectedSlot || !service) return
    setCreating(true)
    setError(null)
    try {
      const res = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slotId: selectedSlot.slotId,
          quantity: 1,
          guestPhone: undefined,
          guestName: undefined,
          customerAddress: service?.locationType === 'AT_CUSTOMER' ? address.trim() : undefined,
          sourceProductId,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to create booking')

      const bookingId = data.booking.id
      setStep('payment')

      // Initialize Paystack payment
      const payRes = await fetch(`/api/bookings/${bookingId}/pay`, { method: 'POST' })
      const payData = await payRes.json()
      if (!payRes.ok) throw new Error(payData.error || 'Failed to initialize payment')

      if (payData.authorizationUrl) {
        window.location.href = payData.authorizationUrl
      } else {
        router.push(`/bookings/${bookingId}/payment-return`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create booking')
    } finally {
      setCreating(false)
    }
  }

  if (serviceLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12">
        <Skeleton className="w-48 h-8" />
      </div>
    )
  }

  if (error || !service) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center py-12 px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent>
            <h2 className="text-xl font-bold text-[#0F1F3D] mb-2">Unable to start booking</h2>
            <p className="text-slate-600 mb-6">{error || 'Service not found'}</p>
            <Button variant="primary" onClick={() => router.push('/services')}>
              Back to Services
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const isAtCustomer = service.locationType === 'AT_CUSTOMER'
  const travelFee = Number(service.travelFee || 0)
  const isCustomQuote = service.pricingType === 'CUSTOM_QUOTE'

  const stepLabels: Record<Step, string> = {
    slots: 'Choose Date & Time',
    details: 'Location Details',
    review: 'Review & Confirm',
    payment: 'Payment',
  }

  const stepOrder: Step[] = ['slots', 'details', 'review', 'payment']
  const currentStepIndex = stepOrder.indexOf(step)

  return (
    <div className="min-h-screen bg-slate-50">
      <nav className="bg-white border-b border-slate-200">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between py-4">
            <div className="flex items-center gap-2">
              <Badge variant="info" size="sm">
                {isCustomQuote ? 'Request to Book' : 'Instant Book'}
              </Badge>
              <span className="text-sm font-medium text-slate-600">
                {isCustomQuote ? 'Deposit held, refunded if vendor declines' : 'Pay deposit to confirm'}
              </span>
            </div>
            <div className="flex gap-1">
              {stepOrder.map((s, i) => (
                <div key={s} className={`flex flex-col items-center gap-1 px-2 ${i === currentStepIndex ? '' : 'opacity-50'}`}>
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold border ${
                    step === s ? 'bg-royal-blue text-white border-royal-blue' : i < currentStepIndex ? 'bg-emerald-100 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-400 border-slate-200'
                  }`}>
                    {i + 1}
                  </div>
                  <span className={`text-[10px] font-medium ${
                    step === s ? 'text-royal-blue font-bold' : 'text-slate-500'
                  }`}>{stepLabels[s]}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </nav>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <Card variant="elevated" className="overflow-hidden">
          <CardContent className="pt-6 pb-10">
            <div className="flex items-center gap-3 mb-6">
              {service.thumbnail ? (
                <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-100 flex-shrink-0">
                  <img src={getOptimizedCloudinaryUrl(service.thumbnail, 80)} alt={service.title} className="object-cover w-full h-full" />
                </div>
              ) : (
                <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center flex-shrink-0">
                  <span className="text-slate-400 text-xs">{service.store.name.charAt(0)}</span>
                </div>
              )}
              <div>
                <h2 className="text-lg font-bold text-[#0F1F3D]">{service.title}</h2>
                <div className="flex items-center gap-1.5 text-xs text-slate-500">
                  <span>{service.store.name}</span>
                  {service.store.isVerified && <span className="text-sky-500">✓</span>}
                </div>
              </div>
            </div>

            {step === 'slots' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-slate-700 mb-3">Select a Date</h3>
                  <div className="flex gap-3 overflow-x-auto scrollbar-hide pb-2">
                    {dateOptions.map((d) => {
                      const selected = selectedDate && isSameDay(selectedDate, d)
                      const todayStr = today.toDateString()
                      const isToday = d.toDateString() === todayStr
                      return (
                        <button
                          key={d.toISOString()}
                          onClick={() => handleSelectDate(d)}
                          className={`flex flex-col items-center gap-1.5 px-3 py-2 rounded-lg border text-sm whitespace-nowrap transition-all ${
                            selected
                              ? 'bg-royal-blue text-white border-royal-blue shadow-sm'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                          }`}
                        >
                          <span className={`font-medium ${selected ? 'text-white' : 'text-slate-600'}`}>{formatSlotDate(d.toISOString())}</span>
                          <span className={`text-[10px] ${selected ? 'text-blue-100' : 'text-slate-400'}`}>{isToday ? 'Today' : ''}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {selectedDate && (
                  <div>
                    <h3 className="text-sm font-semibold text-slate-700 mb-3">Select a Time Slot</h3>
                    {slotsLoading ? (
                      <div className="grid grid-cols-2 gap-3">
                        {[...Array(4)].map((_, i) => (
                          <Skeleton key={i} className="h-10 rounded-lg" />
                        ))}
                      </div>
                    ) : slots.length === 0 ? (
                      <EmptyState
                        icon={<span className="text-slate-400">🕒</span>}
                        title="No available slots"
                        description="No open slots for this date. Please choose another date."
                        actionLabel="Choose another date"
                        onAction={() => setSelectedDate(null)}
                      />
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                        {slots.map((slot) => (
                          <button
                            key={slot.slotId}
                            onClick={() => handleSelectSlot(slot)}
                            className={`flex flex-col items-center justify-between h-20 rounded-xl border p-2 text-center transition-all ${
                              selectedSlot?.slotId === slot.slotId
                                ? 'bg-royal-blue text-white border-royal-blue shadow-sm'
                                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                            }`}
                          >
                            <span className="font-medium text-sm">{formatSlotTime(slot.startAt.toISOString())}</span>
                            <span className="text-[10px]">{formatSlotDate(slot.startAt.toISOString())}</span>
                            <span className={`text-[10px] font-semibold ${
                              selectedSlot?.slotId === slot.slotId ? 'text-white' : 'text-premium-gold'
                            }`}>
                              {formatPrice(slot.price)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {step === 'details' && selectedSlot && (
              <div className="space-y-6">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-slate-700">Selected Slot</h3>
                  <span className="text-xs text-slate-500">
                    {formatSlotDate(selectedSlot.startAt.toISOString())} · {formatSlotTime(selectedSlot.startAt.toISOString())}
                  </span>
                </div>

                {isAtCustomer && (
                  <div>
                     <label className="block text-sm font-semibold text-slate-700 mb-2">
                       Your Address <span className="text-slate-400 font-normal text-xs">(we check it against the vendor&apos;s service area)</span>
                     </label>
                    <Input
                      value={address}
                      onChange={(e) => {
                        setAddress(e.target.value)
                        setAddressError(null)
                      }}
                      placeholder="Street, city, area"
                      className="w-full"
                      error={addressError || undefined}
                    />
                    {addressError && <p className="mt-1 text-xs text-rose-600">{addressError}</p>}
                    {service.serviceArea && (
                      <p className="mt-1 text-xs text-slate-500">
                        Service area: <span className="font-medium text-slate-700">{service.serviceArea}</span>
                      </p>
                    )}
                    <p className="mt-1 text-xs text-slate-500">
                      Travel fee: {travelFee > 0 ? formatPrice(travelFee) : 'Included'}
                    </p>
                  </div>
                )}

                {!isAtCustomer && (
                  <div className="bg-slate-50 rounded-xl p-4">
                    <p className="text-sm text-slate-600">
                      Service location: <span className="font-medium">{service.locationType === 'ONLINE' ? 'Online' : 'At vendor'}</span>
                    </p>
                    {travelFee > 0 && (
                      <p className="mt-1 text-sm text-slate-600">
                        Travel fee: <span className="font-medium">{formatPrice(travelFee)}</span>
                      </p>
                    )}
                  </div>
                )}

                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setStep('slots')} className="flex-1">
                    Change Slot
                  </Button>
                  <Button onClick={handleContinueToReview} className="flex-1">
                    Continue to Review
                  </Button>
                </div>
              </div>
            )}

            {step === 'review' && policy && selectedSlot && (
              <div className="space-y-6">
                <div className="bg-slate-50 rounded-xl p-4 border border-slate-100">
                  <h3 className="text-sm font-semibold text-slate-700 mb-3">Booking Summary</h3>
                  <dl className="grid grid-cols-2 gap-2 text-sm">
                    <div className="col-span-2 border-b border-slate-200 pb-2">
                      <dt className="text-slate-500 text-xs">Service</dt>
                      <dd className="text-slate-900 font-medium">{policy.serviceTitle}</dd>
                    </div>
                    <div className="col-span-2 border-b border-slate-200 pb-2">
                      <dt className="text-slate-500 text-xs">Date & Time</dt>
                      <dd className="text-slate-900 font-medium">
                        {formatSlotDate(policy.slotStartAt)} · {formatSlotTime(policy.slotStartAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 text-xs">Service Price</dt>
                      <dd className="text-slate-900 font-medium">{formatPrice(Number(policy.price))}</dd>
                    </div>
                    {Number(policy.travelFee) > 0 && (
                      <>
                        <dt className="text-slate-500 text-xs">Travel Fee</dt>
                        <dd className="text-slate-900 font-medium">{formatPrice(Number(policy.travelFee))}</dd>
                      </>
                    )}
                    <div className="col-span-2 border-t border-slate-200 pt-2">
                      <dt className="text-slate-500 text-xs">Total</dt>
                      <dd className="text-slate-900 font-bold">{formatPrice(Number(policy.totalAmount))}</dd>
                    </div>
                  </dl>
                </div>

                <div className="bg-white rounded-xl p-4 border border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-700 mb-3">Payment & Deposit</h3>
                  <dl className="grid grid-cols-2 gap-2 text-sm">
                    <div>
                      <dt className="text-slate-500 text-xs">Deposit Due Now</dt>
                      <dd className="text-slate-900 font-medium">{formatPrice(Number(policy.deposit.amount))}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 text-xs">Balance Due on the Day</dt>
                      <dd className="text-slate-900 font-medium">{formatPrice(Number(policy.balanceDue))}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-slate-500 text-xs">Deposit Type</dt>
                      <dd className="text-slate-900 font-medium capitalize">{policy.deposit.type}</dd>
                    </div>
                  </dl>
                </div>

                <div className="bg-slate-50 rounded-xl p-4 border border-slate-100">
                  <h3 className="text-sm font-semibold text-slate-700 mb-3">Cancellation Policy</h3>
                  {policy.cancellationTiers.map((tier, i) => (
                    <div key={i} className="border-b border-slate-100 last:border-0 pb-2 text-sm">
                      <p className="text-slate-600">{tier.description}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        Deadline: {new Date(tier.deadline).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Accra' })}
                      </p>
                    </div>
                  ))}
                </div>

                {isCustomQuote && (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                    <h3 className="text-sm font-semibold text-amber-900 mb-2">Request to Book — Deposit Held</h3>
                    <p className="text-sm text-amber-900">
                      This is a request-to-book service. Your deposit of{' '}
                      <span className="font-medium">{formatPrice(Number(policy.deposit.amount))}</span> is held and will be{' '}
                      <span className="font-medium">refunded automatically</span> if the vendor declines or does not respond{' '}
                      within <span className="font-medium">{policy.vendorResponseHours} hours</span> (VENDOR_RESPONSE_HOURS).
                      You will not be charged unless the vendor accepts the request.
                    </p>
                  </div>
                )}

                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={acceptTerms}
                    onChange={(e) => setAcceptTerms(e.target.checked)}
                    className="mt-1 rounded border-slate-300 text-royal-blue focus:ring-royal-blue"
                  />
                  <label className="text-sm text-slate-600 leading-relaxed">
                    I accept the cancellation policy and agree to pay the deposit of{' '}
                    <span className="font-medium">{formatPrice(Number(policy.deposit.amount))}</span>{' '}
                    now to confirm this booking.
                  </label>
                </div>

                <Button
                  onClick={handleCreateBooking}
                  disabled={!acceptTerms || creating}
                  className="w-full h-12 bg-gradient-to-r from-blue-600 to-blue-800 hover:from-blue-700 hover:to-blue-900 disabled:opacity-60"
                >
                  {creating ? 'Creating Booking...' : (isCustomQuote ? 'Request to Book' : 'Confirm & Pay')}
                </Button>
              </div>
            )}

            {step === 'payment' && (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <div className="w-16 h-16 rounded-full bg-blue-100 flex items-center justify-center mb-4">
                  <svg className="w-8 h-8 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <h3 className="text-lg font-bold text-[#0F1F3D] mb-2">Redirecting to payment...</h3>
                <p className="text-slate-600 mb-6">You&apos;ll be sent to Paystack to complete your deposit payment.</p>
                <Button variant="outline" onClick={handleCreateBooking}>
                  Retry Payment
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
    )
  }
