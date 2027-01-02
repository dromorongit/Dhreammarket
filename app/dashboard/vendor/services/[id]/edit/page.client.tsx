'use client'

import { useState, useEffect } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { Card, CardContent, CardHeader } from '@/components/Card'
import { Button } from '@/components/Button'
import { Input } from '@/components/Input'
import ImageUpload from '@/components/ImageUpload'
import Link from 'next/link'
import { formatPrice } from '@/lib/currency'
import { serviceBookingConfigSchema } from '@/lib/booking/validation'

interface Category {
  id: string
  name: string
  slug?: string
  description?: string
  icon?: string
  isActive: boolean
  isFeatured: boolean
  serviceCount?: number
}

interface ServiceImage {
  id: string
  imageUrl: string
  displayOrder: number
}

interface Service {
  id: string
  title: string
  description: string | null
  shortDescription: string | null
  startingPrice: number | string
  depositAmount: number | string
  durationMins: number
  locationType: string
  serviceArea: string | null
  travelFee: number | string
  bufferMins: number
  bookingMode: string
  pricingType: string
  deliveryType: string
  availabilityStatus: string
  status: string
  bookingEnabled: boolean
  thumbnail: string | null
  images: ServiceImage[]
  categoryId: string
  tags: string[]
  requirementsFromCustomer: string | null
  estimatedDeliveryTime: string | null
  isFeatured: boolean
}

const LOCATION_OPTIONS = [
  { value: 'AT_VENDOR', label: 'At vendor location' },
  { value: 'AT_CUSTOMER', label: 'At customer location' },
  { value: 'ONLINE', label: 'Online' },
] as const

const BOOKING_MODE_OPTIONS = [
  { value: 'INSTANT', label: 'Instant booking' },
  { value: 'REQUEST', label: 'Request booking' },
] as const

export default function VendorEditServicePageClient() {
  const router = useRouter()
  const params = useParams()
  const serviceId = params!.id as string

  const [categories, setCategories] = useState<Category[]>([])
  const [service, setService] = useState<Service | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [isOnboarded, setIsOnboarded] = useState<boolean | null>(null)
  const [categorySearch, setCategorySearch] = useState('')
  const [showCategoryDropdown, setShowCategoryDropdown] = useState(false)
  const filteredCategories = categories.filter(cat =>
    cat.isActive && cat.name.toLowerCase().includes(categorySearch.toLowerCase())
  )
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    shortDescription: '',
    startingPrice: '',
    pricingType: 'FIXED_PRICE',
    deliveryType: 'ONLINE',
    availabilityStatus: 'AVAILABLE',
    status: 'DRAFT',
    categoryId: '',
    requirementsFromCustomer: '',
    estimatedDeliveryTime: '',
    tags: '',
    thumbnail: '',
    gallery: [''] as string[],
    isFeatured: false,
    durationMins: '60',
    depositAmount: '0',
    locationType: 'AT_VENDOR',
    serviceArea: '',
    travelFee: '0',
    bufferMins: '15',
    bookingMode: 'INSTANT',
    bookingEnabled: false,
  })
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    const loadAllData = async () => {
      await Promise.all([
        checkOnboardingStatus(),
        fetchCategories(),
        fetchService(),
      ])
      setLoading(false)
    }
    loadAllData()
  }, [serviceId])

  const checkOnboardingStatus = async () => {
    try {
      const response = await fetch('/api/store')
      if (response.ok) {
        const data = await response.json()
        setIsOnboarded(!!data.store?.categoryId)
      } else {
        setIsOnboarded(false)
      }
    } catch (error) {
      console.error('Error checking onboarding status:', error)
      setIsOnboarded(false)
    }
  }

  const fetchCategories = async () => {
    try {
      const response = await fetch('/api/service-categories')
      if (response.ok) {
        const data = await response.json()
        setCategories(data.categories || [])
      }
    } catch (error) {
      console.error('Error fetching service categories:', error)
    }
  }

  const fetchService = async () => {
    try {
      const response = await fetch(`/api/vendor/services/${serviceId}`)
      if (response.ok) {
        const data = await response.json()
        const s = data.service as Service
        setService(s)

        const imageUrls = s.images?.map((img) => img.imageUrl) || []

        setFormData({
          title: s.title,
          description: s.description || '',
          shortDescription: s.shortDescription || '',
          startingPrice: String(s.startingPrice),
          depositAmount: String(s.depositAmount),
          durationMins: String(s.durationMins ?? 60),
          locationType: s.locationType || 'AT_VENDOR',
          serviceArea: s.serviceArea || '',
          travelFee: String(s.travelFee),
          bufferMins: String(s.bufferMins ?? 15),
          bookingMode: s.bookingMode || 'INSTANT',
          pricingType: s.pricingType,
          deliveryType: s.deliveryType,
          availabilityStatus: s.availabilityStatus,
          status: s.status,
          bookingEnabled: s.bookingEnabled ?? false,
          categoryId: s.categoryId,
          requirementsFromCustomer: s.requirementsFromCustomer || '',
          estimatedDeliveryTime: s.estimatedDeliveryTime || '',
          tags: s.tags?.join(', ') || '',
          thumbnail: s.thumbnail || '',
          gallery: imageUrls.length > 0 ? imageUrls : [''],
          isFeatured: s.isFeatured,
        })
      } else {
        alert('Service not found')
        router.push('/dashboard/vendor/services')
      }
    } catch (error) {
      console.error('Error loading service:', error)
      alert('Error loading service')
      router.push('/dashboard/vendor/services')
    }
  }

  const validateBookingConfig = (): boolean => {
    const result = serviceBookingConfigSchema.safeParse({
      durationMins: Number(formData.durationMins),
      depositAmount: Number(formData.depositAmount),
      locationType: formData.locationType,
      serviceArea: formData.serviceArea || undefined,
      travelFee: Number(formData.travelFee),
      bufferMins: Number(formData.bufferMins),
      bookingMode: formData.bookingMode,
    })
    if (!result.success) {
      const fieldErrors = result.error.flatten().fieldErrors
      const nextErrors: Record<string, string> = {}
      for (const [key, messages] of Object.entries(fieldErrors)) {
        if (messages && messages.length) nextErrors[key] = messages[0]
      }
      setErrors(prev => ({ ...prev, ...nextErrors }))
      return false
    }
    return true
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrors({})
    setSaving(true)

    if (!formData.title.trim()) {
      setErrors({ title: 'Service title is required' })
      setSaving(false)
      return
    }

    if (!formData.categoryId) {
      setErrors({ categoryId: 'Please select a service category' })
      setSaving(false)
      return
    }

    if (!formData.startingPrice || parseFloat(formData.startingPrice) < 0) {
      setErrors({ startingPrice: 'Valid starting price is required' })
      setSaving(false)
      return
    }

    const price = parseFloat(formData.startingPrice) || 0
    const deposit = parseFloat(formData.depositAmount) || 0
    if (deposit > price) {
      setErrors({ depositAmount: 'Deposit cannot exceed the starting price' })
      setSaving(false)
      return
    }

    if (!validateBookingConfig()) {
      setSaving(false)
      return
    }

    try {
      const tagsArray = formData.tags
        .split(',')
        .map(tag => tag.trim())
        .filter(tag => tag.length > 0)

      const galleryUrls = formData.gallery.filter(url => url.trim() !== '')
      const images = galleryUrls.map((url, index) => ({
        imageUrl: url,
        displayOrder: index,
      }))

      const isAtCustomer = formData.locationType === 'AT_CUSTOMER'

      const serviceData = {
        title: formData.title.trim(),
        description: formData.description.trim() || null,
        shortDescription: formData.shortDescription.trim() || null,
        startingPrice: parseFloat(formData.startingPrice),
        depositAmount: parseFloat(formData.depositAmount),
        durationMins: parseInt(formData.durationMins, 10),
        locationType: formData.locationType,
        serviceArea: isAtCustomer && formData.serviceArea.trim()
          ? formData.serviceArea.trim()
          : null,
        travelFee: isAtCustomer ? parseFloat(formData.travelFee) : 0,
        bufferMins: parseInt(formData.bufferMins, 10),
        bookingMode: formData.bookingMode,
        pricingType: formData.pricingType,
        deliveryType: formData.deliveryType,
        availabilityStatus: formData.availabilityStatus,
        status: formData.status,
        bookingEnabled: formData.bookingEnabled,
        categoryId: formData.categoryId,
        requirementsFromCustomer: formData.requirementsFromCustomer.trim() || null,
        estimatedDeliveryTime: formData.estimatedDeliveryTime.trim() || null,
        tags: tagsArray,
        thumbnail: formData.thumbnail || null,
        images,
        isFeatured: formData.isFeatured,
      }

      const response = await fetch(`/api/vendor/services/${serviceId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(serviceData),
      })

      if (response.ok) {
        alert('Service updated successfully!')
        router.push('/dashboard/vendor/services')
      } else {
        const error = await response.json()
        if (error.error) {
          setErrors({ general: error.error })
        }
      }
    } catch (error) {
      console.error('Error updating service:', error)
      setErrors({ general: 'An error occurred while updating the service' })
    } finally {
      setSaving(false)
    }
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value, type } = e.target
    setFormData(prev => ({
      ...prev,
      [name]: type === 'checkbox' ? (e.target as HTMLInputElement).checked : value,
    }))
  }

  if (isOnboarded === null || loading) {
    return (
      <div className="min-h-screen bg-gray-50 py-8">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center">Loading...</div>
        </div>
      </div>
    )
  }

  if (!isOnboarded) {
    return (
      <div className="min-h-screen bg-gray-50 py-8">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
          <Card>
            <CardContent className="text-center py-12">
              <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-amber-100 flex items-center justify-center">
                <svg className="w-8 h-8 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 9l-.732-2.28A2 2 0 0115.567 7H18a2 2 0 012 2v5a2 2 0 01-2 2h-5l-1 1-1-1H9a2 2 0 012-2V7a2 2 0 012-2h2.432l1.132 2.707c.77 1.333-.192 2.541-1.732 3z" />
                </svg>
              </div>
              <h3 className="text-lg font-medium text-gray-900 mb-2">Complete Your Store Setup</h3>
              <p className="text-gray-600 mb-6">
                You need to set up your store and select a category before managing services.
              </p>
              <Button asChild>
                <Link href="/dashboard/vendor/store">Complete Store Setup</Link>
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    )
  }

  const isAtCustomer = formData.locationType === 'AT_CUSTOMER'
  const price = parseFloat(formData.startingPrice) || 0
  const deposit = parseFloat(formData.depositAmount) || 0
  const balance = price - deposit

  const depositChecklist = deposit > 0
  const weeklyHoursChecklist = parseInt(formData.durationMins, 10) > 0
  const publishedChecklist = formData.status === 'PUBLISHED'
  const checklistComplete = depositChecklist && weeklyHoursChecklist && publishedChecklist

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-8">
          <button
            onClick={() => router.push('/dashboard/vendor/services')}
            className="text-blue-600 hover:text-blue-800 mb-4 inline-flex items-center"
          >
            ← Back to Services
          </button>
          <h1 className="text-3xl font-bold text-gray-900">Edit Service</h1>
          <p className="text-gray-600 mt-2">Update your service information</p>
        </div>

        <Card>
          <CardHeader>
            <h2 className="text-xl font-semibold text-gray-900">Service Information</h2>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-6">
              <div>
                <label htmlFor="title" className="block text-sm font-medium text-gray-700 mb-2">
                  Service Title *
                </label>
                <Input
                  id="title"
                  name="title"
                  type="text"
                  required
                  value={formData.title}
                  onChange={handleChange}
                  placeholder="Enter service title"
                />
                {errors.title && <div className="text-red-600 text-sm mt-1">{errors.title}</div>}
              </div>

              <div>
                <label htmlFor="shortDescription" className="block text-sm font-medium text-gray-700 mb-2">
                  Short Description
                </label>
                <textarea
                  id="shortDescription"
                  name="shortDescription"
                  rows={2}
                  value={formData.shortDescription}
                  onChange={handleChange}
                  placeholder="Brief summary of your service"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              <div>
                <label htmlFor="description" className="block text-sm font-medium text-gray-700 mb-2">
                  Description
                </label>
                <textarea
                  id="description"
                  name="description"
                  rows={4}
                  value={formData.description}
                  onChange={handleChange}
                  placeholder="Describe your service in detail"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="startingPrice" className="block text-sm font-medium text-gray-700 mb-2">
                    Starting Price (GHS) *
                  </label>
                  <Input
                    id="startingPrice"
                    name="startingPrice"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={formData.startingPrice}
                    onChange={handleChange}
                    placeholder="0.00"
                  />
                  {errors.startingPrice && <div className="text-red-600 text-sm mt-1">{errors.startingPrice}</div>}
                </div>
                <div>
                  <label htmlFor="pricingType" className="block text-sm font-medium text-gray-700 mb-2">
                    Pricing Type
                  </label>
                  <select
                    id="pricingType"
                    name="pricingType"
                    value={formData.pricingType}
                    onChange={handleChange}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                  >
                    <option value="FIXED_PRICE">Fixed Price</option>
                    <option value="STARTING_FROM">Starting From</option>
                    <option value="HOURLY">Hourly</option>
                    <option value="CUSTOM_QUOTE">Custom Quote</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="deliveryType" className="block text-sm font-medium text-gray-700 mb-2">
                    Delivery Type
                  </label>
                  <select
                    id="deliveryType"
                    name="deliveryType"
                    value={formData.deliveryType}
                    onChange={handleChange}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                  >
                    <option value="ONLINE">Online</option>
                    <option value="REMOTE">Remote</option>
                    <option value="ON_SITE">On Site</option>
                    <option value="HOME_SERVICE">Home Service</option>
                    <option value="HYBRID">Hybrid</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="estimatedDeliveryTime" className="block text-sm font-medium text-gray-700 mb-2">
                    Estimated Delivery Time
                  </label>
                  <Input
                    id="estimatedDeliveryTime"
                    name="estimatedDeliveryTime"
                    type="text"
                    value={formData.estimatedDeliveryTime}
                    onChange={handleChange}
                    placeholder="e.g., 3-5 days"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="relative">
                  <label htmlFor="categoryId" className="block text-sm font-medium text-gray-700 mb-2">
                    Service Category *
                  </label>
                  <input
                    id="categoryId"
                    type="text"
                    value={categorySearch}
                    onChange={(e) => {
                      setCategorySearch(e.target.value)
                      setShowCategoryDropdown(true)
                    }}
                    onFocus={() => setShowCategoryDropdown(true)}
                    placeholder="Search and select a category..."
                    className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                    autoComplete="off"
                  />
                  {showCategoryDropdown && (
                    <div className="absolute z-10 mt-1 w-full bg-white border border-gray-200 rounded-md shadow-lg max-h-48 overflow-auto">
                      {filteredCategories.length === 0 ? (
                        <div className="px-3 py-2 text-sm text-gray-500">No active categories found</div>
                      ) : (
                        filteredCategories.map(cat => (
                          <div
                            key={cat.id}
                            className="px-3 py-2 cursor-pointer hover:bg-blue-50 text-sm"
                            onClick={() => {
                              setFormData(prev => ({ ...prev, categoryId: cat.id }))
                              setCategorySearch(cat.name)
                              setShowCategoryDropdown(false)
                            }}
                          >
                            <span className="font-medium">{cat.name}</span>
                            {cat.isFeatured && (
                              <span className="ml-2 text-xs text-amber-600">Featured</span>
                            )}
                            <span className="ml-2 text-xs text-gray-400">({cat.serviceCount || 0} services)</span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                  {errors.categoryId && <div className="text-red-600 text-sm mt-1">{errors.categoryId}</div>}
                </div>
                <div>
                  <label htmlFor="availabilityStatus" className="block text-sm font-medium text-gray-700 mb-2">
                    Availability Status
                  </label>
                  <select
                    id="availabilityStatus"
                    name="availabilityStatus"
                    value={formData.availabilityStatus}
                    onChange={handleChange}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                  >
                    <option value="AVAILABLE">Available</option>
                    <option value="BUSY">Busy</option>
                    <option value="UNAVAILABLE">Unavailable</option>
                    <option value="TEMPORARILY_CLOSED">Temporarily Closed</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="status" className="block text-sm font-medium text-gray-700 mb-2">
                  Service Status
                </label>
                <select
                  id="status"
                  name="status"
                  value={formData.status}
                  onChange={handleChange}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                >
                  <option value="DRAFT">Draft</option>
                  <option value="PUBLISHED">Published</option>
                </select>
              </div>

              <div>
                <label htmlFor="requirementsFromCustomer" className="block text-sm font-medium text-gray-700 mb-2">
                  Requirements From Customer
                </label>
                <textarea
                  id="requirementsFromCustomer"
                  name="requirementsFromCustomer"
                  rows={3}
                  value={formData.requirementsFromCustomer}
                  onChange={handleChange}
                  placeholder="What do you need from the customer to get started?"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              <div>
                <label htmlFor="tags" className="block text-sm font-medium text-gray-700 mb-2">
                  Service Tags
                </label>
                <Input
                  id="tags"
                  name="tags"
                  type="text"
                  value={formData.tags}
                  onChange={handleChange}
                  placeholder="e.g., design, logo, branding (comma separated)"
                />
                <p className="text-xs text-gray-500 mt-1">Separate tags with commas</p>
              </div>

              <Card variant="outline" className="mt-4">
                <CardHeader>
                  <h2 className="text-xl font-semibold text-gray-900">Booking &amp; Pricing</h2>
                </CardHeader>
                <CardContent className="space-y-6">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="durationMins" className="block text-sm font-medium text-gray-700 mb-2">
                        Service Duration (minutes) *
                      </label>
                      <Input
                        id="durationMins"
                        name="durationMins"
                        type="number"
                        min="15"
                        max="480"
                        required
                        value={formData.durationMins}
                        onChange={handleChange}
                        placeholder="60"
                      />
                      {errors.durationMins && <div className="text-red-600 text-sm mt-1">{errors.durationMins}</div>}
                    </div>
                    <div>
                      <label htmlFor="bookingMode" className="block text-sm font-medium text-gray-700 mb-2">
                        Booking Mode
                      </label>
                      <select
                        id="bookingMode"
                        name="bookingMode"
                        value={formData.bookingMode}
                        onChange={handleChange}
                        className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                      >
                        {BOOKING_MODE_OPTIONS.map(opt => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="depositAmount" className="block text-sm font-medium text-gray-700 mb-2">
                        Deposit (GHS)
                      </label>
                      <Input
                        id="depositAmount"
                        name="depositAmount"
                        type="number"
                        step="0.01"
                        min="0"
                        value={formData.depositAmount}
                        onChange={handleChange}
                        placeholder="0.00"
                      />
                      {errors.depositAmount && <div className="text-red-600 text-sm mt-1">{errors.depositAmount}</div>}
                       <p className="text-xs text-slate-500 mt-1">
                         Deposit falls back to your category&apos;s deposit rate when set to 0.
                       </p>
                    </div>
                    <div>
                      <label htmlFor="bufferMins" className="block text-sm font-medium text-gray-700 mb-2">
                        Buffer Between Bookings (minutes)
                      </label>
                      <Input
                        id="bufferMins"
                        name="bufferMins"
                        type="number"
                        min="0"
                        max="480"
                        value={formData.bufferMins}
                        onChange={handleChange}
                        placeholder="15"
                      />
                      {errors.bufferMins && <div className="text-red-600 text-sm mt-1">{errors.bufferMins}</div>}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="bookingEnabled" className="block text-sm font-medium text-gray-700 mb-2">
                      Accept online bookings
                    </label>
                    <div className="flex items-center gap-3">
                      <input
                        id="bookingEnabled"
                        name="bookingEnabled"
                        type="checkbox"
                        checked={formData.bookingEnabled}
                        onChange={handleChange}
                        disabled={!checklistComplete}
                        className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 rounded"
                      />
                      <span className="text-sm font-medium text-gray-700">
                        Allow customers to book and pay online
                      </span>
                    </div>
                    {!checklistComplete && (
                      <p className="text-xs text-red-600 mt-1">
                        Enable online bookings once all requirements below are met.
                      </p>
                    )}
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 mt-3">
                      <div className="text-sm font-semibold text-slate-900 mb-3">Requirements to accept online bookings</div>
                      <div className="space-y-2">
                        <div className="flex items-center gap-2 text-sm">
                          <span className={`${depositChecklist ? 'text-emerald-600' : 'text-slate-400'}`}>
                            {depositChecklist ? '✓' : '○'}
                          </span>
                          <span>Deposit above 0 or category deposit rate</span>
                        </div>
                        <div className="flex items-center gap-2 text-sm">
                          <span className={`${weeklyHoursChecklist ? 'text-emerald-600' : 'text-slate-400'}`}>
                            {weeklyHoursChecklist ? '✓' : '○'}
                          </span>
                          <span>Weekly hours set</span>
                        </div>
                        <div className="flex items-center gap-2 text-sm">
                          <span className={`${publishedChecklist ? 'text-emerald-600' : 'text-slate-400'}`}>
                            {publishedChecklist ? '✓' : '○'}
                          </span>
                          <span>Service published</span>
                        </div>
                      </div>
                       <p className="text-xs text-slate-500 mt-2">
                         Online bookings require a deposit (above 0, or your category&apos;s deposit rate applies when the
                         deposit is 0), configured weekly hours, and a published service.
                       </p>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="locationType" className="block text-sm font-medium text-gray-700 mb-2">
                      Location Type *
                    </label>
                    <select
                      id="locationType"
                      name="locationType"
                      value={formData.locationType}
                      onChange={handleChange}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                    >
                      {LOCATION_OPTIONS.map(opt => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                    {errors.locationType && <div className="text-red-600 text-sm mt-1">{errors.locationType}</div>}
                  </div>

                  {isAtCustomer && (
                    <>
                      <div>
                        <label htmlFor="serviceArea" className="block text-sm font-medium text-gray-700 mb-2">
                          Service Area
                        </label>
                        <Input
                          id="serviceArea"
                          name="serviceArea"
                          type="text"
                          value={formData.serviceArea}
                          onChange={handleChange}
                          placeholder="e.g., Accra, Kumasi, East Legon"
                        />
                        {errors.serviceArea && <div className="text-red-600 text-sm mt-1">{errors.serviceArea}</div>}
                      </div>
                      <div>
                        <label htmlFor="travelFee" className="block text-sm font-medium text-gray-700 mb-2">
                          Travel Fee (GHS)
                        </label>
                        <Input
                          id="travelFee"
                          name="travelFee"
                          type="number"
                          step="0.01"
                          min="0"
                          value={formData.travelFee}
                          onChange={handleChange}
                          placeholder="0.00"
                        />
                        {errors.travelFee && <div className="text-red-600 text-sm mt-1">{errors.travelFee}</div>}
                      </div>
                    </>
                  )}

                  <div className="bg-blue-50 border border-blue-100 rounded-xl p-4">
                    <div className="text-sm font-semibold text-blue-900 mb-3">Customer-facing price preview</div>
                    <div className="grid grid-cols-3 gap-4 text-center">
                      <div>
                        <p className="text-xs text-blue-600 uppercase font-semibold">Price</p>
                        <p className="text-xl font-bold text-gray-900">{formatPrice(price)}</p>
                      </div>
                      <div>
                        <p className="text-xs text-blue-600 uppercase font-semibold">Deposit</p>
                        <p className="text-xl font-bold text-gray-900">{formatPrice(deposit)}</p>
                      </div>
                      <div>
                        <p className="text-xs text-blue-600 uppercase font-semibold">Balance due</p>
                        <p className="text-xl font-bold text-gray-900">{formatPrice(balance < 0 ? 0 : balance)}</p>
                      </div>
                    </div>
                    {deposit > 0 && (
                      <p className="mt-2 text-xs text-blue-600">
                        Customer pays {formatPrice(deposit)} now; remaining {formatPrice(balance < 0 ? 0 : balance)} due at the appointment.
                      </p>
                    )}
                  </div>

                  {errors.general && (
                    <div className="text-red-600 text-sm">{errors.general}</div>
                  )}
                </CardContent>
              </Card>

              <ImageUpload
                value={formData.thumbnail ? [formData.thumbnail] : []}
                onChange={(urls) => setFormData(prev => ({ ...prev, thumbnail: urls[0] || '' }))}
                folder="services"
                maxFiles={1}
                maxSizeMB={5}
                label="Cover Image"
                hint="Upload a cover image for your service."
              />

              <ImageUpload
                value={formData.gallery}
                onChange={(urls) => setFormData(prev => ({ ...prev, gallery: urls }))}
                folder="services"
                maxFiles={5}
                maxSizeMB={5}
                label="Gallery Images"
                hint="Upload additional images for your service gallery."
              />

              <div className="flex items-center gap-2">
                <input
                  id="isFeatured"
                  name="isFeatured"
                  type="checkbox"
                  checked={formData.isFeatured}
                  onChange={handleChange}
                  className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 rounded"
                />
                <label htmlFor="isFeatured" className="block text-sm font-medium text-gray-700">
                  Feature this service
                </label>
              </div>

              <div className="flex justify-end space-x-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => router.push('/dashboard/vendor/services')}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? 'Updating Service...' : 'Update Service'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
