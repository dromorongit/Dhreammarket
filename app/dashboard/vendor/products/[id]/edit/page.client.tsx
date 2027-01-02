'use client'

import { useState, useEffect } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { Card, CardContent, CardHeader } from '@/components/Card'
import { Button } from '@/components/Button'
import { Input } from '@/components/Input'
import { Skeleton } from '@/components/Skeleton'
import ImageUpload from '@/components/ImageUpload'
import { SearchableCategorySelector } from '@/components/SearchableCategorySelector'
import Toggle from '@/components/settings/Toggle'
import Link from 'next/link'
import { formatPrice } from '@/lib/currency'

interface Category {
  id: string
  name: string
  slug?: string
  parentId: string | null
  children?: Category[]
}

interface Brand {
  id: string
  name: string
  slug: string
  logo?: string | null
}

interface ProductVariant {
  id: string
  color?: string
  size?: string
  age?: string
  sku?: string
  stock?: number
  price?: number
  costPrice?: number | null
  active?: boolean
}

interface Product {
  id: string
  name: string
  description: string | null
  price: number
  salesPrice?: number | null
  dealsPrice?: number | null
  costPrice?: number | null
  brandId?: string | null
  brand?: {
    id: string
    name: string
  } | null
  stock: number
  reservedQuantity?: number
  lowStockThreshold?: number
  categoryId: string
  store?: {
    id: string
  }
  availabilityType?: string
  expectedArrivalDate?: string | null
  estimatedFulfillmentDays?: number | null
  preOrderNotes?: string | null
  expectedRestockDate?: string | null
  backOrderNotes?: string | null
  isReturnable?: boolean
  images: Array<{
    id: string
    url: string
    alt: string | null
  }>
  variants: ProductVariant[]
  categoryAssignments?: Array<{
    productCategoryId: string
    productCategory: {
      id: string
      name: string
    }
  }>
}

interface Store {
  acceptsPreOrders: boolean
  acceptsBackOrders: boolean
}

export default function VendorEditProductPageClient() {
  const router = useRouter()
  const params = useParams()
  const productId = params!.id as string

  const [categories, setCategories] = useState<Category[]>([])
  const [brands, setBrands] = useState<Brand[]>([])
  const [product, setProduct] = useState<Product | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [isOnboarded, setIsOnboarded] = useState<boolean | null>(null)
  const [store, setStore] = useState<Store | null>(null)
  const [storeId, setStoreId] = useState<string | null>(null)
  const [availableServices, setAvailableServices] = useState<Array<{
    id: string
    title: string
    slug: string
    bookingEnabled: boolean
    thumbnail: string | null
    startingPrice: number
    depositAmount: number
  }>>([])
  const [serviceLinks, setServiceLinks] = useState<Array<{
    serviceId: string
    label: string
    sortOrder: number
  }>>([])
  const [servicesLoading, setServicesLoading] = useState(false)
  const [linksLoading, setLinksLoading] = useState(false)
  const [linkEdits, setLinkEdits] = useState<Record<string, string>>({})
  const [newLinkServiceId, setNewLinkServiceId] = useState<string | null>(null)
  const [newLinkLabel, setNewLinkLabel] = useState('')
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    price: '',
    stock: '',
    lowStockThreshold: '',
    salesPrice: '',
    dealsPrice: '',
    costPrice: '',
    brandId: '',
    categoryIds: [] as string[],
    imageUrls: [''],
    variants: [] as ProductVariant[],
    availabilityType: 'IN_STOCK',
    expectedArrivalDate: '',
    estimatedFulfillmentDays: '',
    preOrderNotes: '',
    expectedRestockDate: '',
    backOrderNotes: '',
    isReturnable: true,
  })
  const [errors, setErrors] = useState<Record<string, string>>({})

  const SIZE_OPTIONS = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL']
  const AGE_OPTIONS = ['0-3 Months', '3-6 Months', '6-9 Months', '9-12 Months', '1-2 Years', '2-3 Years', '3-4 Years', '4-5 Years', '5-7 Years', '7-9 Years', '9-11 Years', '11-13 Years', '13-15 Years', '15-17 Years', '18+']

  useEffect(() => {
    const loadAllData = async () => {
      await checkOnboardingStatus()
      await fetchCategories()
      await fetchBrands()
      await fetchProduct() // sets storeId before services are loaded
      await Promise.all([fetchAvailableServices(), fetchProductLinks()])
      setLoading(false)
    }
    loadAllData()
  }, [productId])

  const checkOnboardingStatus = async () => {
    try {
      const response = await fetch('/api/store')
      if (response.ok) {
        const data = await response.json()
        setIsOnboarded(!!data.store?.categoryId)
        if (data.store) {
          setStore({
            acceptsPreOrders: data.store.acceptsPreOrders || false,
            acceptsBackOrders: data.store.acceptsBackOrders || false,
          })
        }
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
      const response = await fetch('/api/categories')
      if (response.ok) {
        const data = await response.json()
        setCategories(data.categories)
      }
    } catch (error) {
      console.error('Error fetching categories:', error)
    }
  }

  const fetchBrands = async () => {
    try {
      const response = await fetch('/api/brands')
      if (response.ok) {
        const data = await response.json()
        setBrands(data.brands || [])
      }
    } catch (error) {
      console.error('Error fetching brands:', error)
    }
  }

  const fetchAvailableServices = async () => {
    if (!storeId) return
    setServicesLoading(true)
    try {
      const response = await fetch(`/api/services?vendorId=${encodeURIComponent(storeId)}&limit=100`)
      if (response.ok) {
        const data = await response.json()
        const services = (data.services || []).filter((s: any) => s.bookingEnabled)
        setAvailableServices(services.map((s: any) => ({
          id: s.id,
          title: s.title,
          slug: s.slug,
          bookingEnabled: s.bookingEnabled,
          thumbnail: s.thumbnail,
          startingPrice: Number(s.startingPrice || 0),
          depositAmount: Number(s.depositAmount || 0),
        })))
      }
    } catch (error) {
      console.error('Error fetching available services:', error)
    } finally {
      setServicesLoading(false)
    }
  }

  const fetchProductLinks = async () => {
    setLinksLoading(true)
    try {
      const response = await fetch(`/api/products/${productId}/services`)
      if (response.ok) {
        const data = await response.json()
        const links = (data.services || []).map((s: any) => ({
          serviceId: s.id,
          label: s.label || s.service?.title || '',
          sortOrder: s.sortOrder ?? 0,
        }))
        setServiceLinks(links)
      }
    } catch (error) {
      console.error('Error fetching product service links:', error)
    } finally {
      setLinksLoading(false)
    }
  }

  const fetchProduct = async () => {
    try {
      const response = await fetch(`/api/products/${productId}`)
      if (response.ok) {
        const data = await response.json()
        const p = data.product as Product
        setProduct(p)
        if (p.store?.id) {
          setStoreId(p.store.id)
        }

        const categoryIds = (p.categoryAssignments || [])
          .map((assignment: any) => assignment.productCategoryId)
          .filter((id: string) => id)

        setFormData({
          name: p.name,
          description: p.description || '',
          price: p.price.toString(),
          stock: p.stock.toString(),
          lowStockThreshold: p.lowStockThreshold !== undefined && p.lowStockThreshold !== null ? p.lowStockThreshold.toString() : '5',
          salesPrice: p.salesPrice ? p.salesPrice.toString() : '',
          dealsPrice: p.dealsPrice ? p.dealsPrice.toString() : '',
          costPrice: p.costPrice !== null && p.costPrice !== undefined ? p.costPrice.toString() : '',
          brandId: p.brandId || '',
          categoryIds: categoryIds.length > 0 ? categoryIds : [p.categoryId],
          imageUrls: p.images.length > 0
            ? p.images.map((img) => img.url)
            : [''],
          variants: p.variants || [],
          availabilityType: p.availabilityType || 'IN_STOCK',
          expectedArrivalDate: p.expectedArrivalDate ? new Date(p.expectedArrivalDate).toISOString().split('T')[0] : '',
          estimatedFulfillmentDays: p.estimatedFulfillmentDays ? p.estimatedFulfillmentDays.toString() : '',
          preOrderNotes: p.preOrderNotes || '',
          expectedRestockDate: p.expectedRestockDate ? new Date(p.expectedRestockDate).toISOString().split('T')[0] : '',
          backOrderNotes: p.backOrderNotes || '',
          isReturnable: p.isReturnable !== false,
        })
      } else {
        alert('Product not found')
        router.push('/dashboard/vendor/products')
      }
    } catch (error) {
      console.error('Error fetching product:', error)
      alert('Error loading product')
      router.push('/dashboard/vendor/products')
    }
  }

  const addVariant = () => {
    setFormData(prev => ({
      ...prev,
      variants: [...prev.variants, { id: '', color: '', size: '', age: '', sku: '', stock: 0, active: true }]
    }))
  }

  const removeVariant = (index: number) => {
    setFormData(prev => ({
      ...prev,
      variants: prev.variants.filter((_, i) => i !== index)
    }))
  }

  const updateVariant = (index: number, field: keyof ProductVariant, value: any) => {
    setFormData(prev => {
      const newVariants = [...prev.variants]
      newVariants[index] = { ...newVariants[index], [field]: value }
      return { ...prev, variants: newVariants }
    })
  }

  const handleLinkLabelChange = (serviceId: string, value: string) => {
    setLinkEdits(prev => ({ ...prev, [serviceId]: value }))
  }

  const handleAddLink = () => {
    if (!newLinkServiceId) return
    const alreadyLinked = serviceLinks.some((l) => l.serviceId === newLinkServiceId)
    if (alreadyLinked) return
    const service = availableServices.find((s) => s.id === newLinkServiceId)
    setServiceLinks(prev => [
      ...prev,
      {
        serviceId: newLinkServiceId,
        label: newLinkLabel.trim() || (service?.title || 'Book service'),
        sortOrder: prev.length,
      },
    ])
    setNewLinkServiceId(null)
    setNewLinkLabel('')
  }

  const handleRemoveLink = (serviceId: string) => {
    setServiceLinks(prev => prev.filter((l) => l.serviceId !== serviceId))
    setLinkEdits(prev => {
      const next = { ...prev }
      delete next[serviceId]
      return next
    })
  }

  const linkedServiceIds = new Set(serviceLinks.map((l) => l.serviceId))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrors({})
    setSaving(true)

    if ((formData.categoryIds || []).length === 0) {
      setErrors({ general: 'Please select at least one category' })
      setSaving(false)
      return
    }

    if (formData.availabilityType === 'PREORDER' && formData.expectedArrivalDate && isNaN(new Date(formData.expectedArrivalDate).getTime())) {
      setErrors({ expectedArrivalDate: 'Invalid expected arrival date' })
      setSaving(false)
      return
    }

    if (formData.availabilityType === 'BACKORDER' && !formData.expectedRestockDate) {
      setErrors({ expectedRestockDate: 'Expected restock date is required for backorder items' })
      setSaving(false)
      return
    }

    try {
      const productData = {
        ...formData,
        price: parseFloat(formData.price),
        stock: parseInt(formData.stock),
        lowStockThreshold: parseInt(formData.lowStockThreshold) || 5,
        salesPrice: formData.salesPrice ? parseFloat(formData.salesPrice) : null,
        dealsPrice: formData.dealsPrice ? parseFloat(formData.dealsPrice) : null,
        costPrice: formData.costPrice === '' ? null : parseFloat(formData.costPrice),
        brandId: formData.brandId || null,
        imageUrls: formData.imageUrls.filter(url => url.trim() !== ''),
        variants: formData.variants.filter(v => v.color || v.size || v.age).map(v => ({
          ...v,
          costPrice: v.costPrice === null || v.costPrice === undefined ? null : v.costPrice,
        })),
        expectedArrivalDate: formData.expectedArrivalDate || null,
        estimatedFulfillmentDays: formData.estimatedFulfillmentDays || null,
        preOrderNotes: formData.preOrderNotes || null,
        expectedRestockDate: formData.expectedRestockDate || null,
        backOrderNotes: formData.backOrderNotes || null,
        isReturnable: formData.isReturnable,
        productServiceLinks: serviceLinks.map((l) => ({
          serviceId: l.serviceId,
          label: linkEdits[l.serviceId] ?? l.label,
          sortOrder: l.sortOrder,
        })),
      }

      const response = await fetch(`/api/products/${productId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(productData),
      })

      if (response.ok) {
        alert('Product updated successfully!')
        router.push('/dashboard/vendor/products')
      } else {
        const error = await response.json()
        if (error.error) {
          setErrors({ general: error.error })
        }
      }
    } catch (error) {
      console.error('Error updating product:', error)
      setErrors({ general: 'An error occurred while updating the product' })
    } finally {
      setSaving(false)
    }
  }

  const handleCategoryChange = (categoryIds: string[]) => {
    setFormData(prev => ({ ...prev, categoryIds }))
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setFormData(prev => ({ ...prev, [e.target.name]: e.target.value }))
  }

  // A cost above the selling price is allowed, but the vendor should know.
  const costAbovePrice =
    formData.costPrice !== '' &&
    formData.price !== '' &&
    parseFloat(formData.costPrice) > parseFloat(formData.price)

  const getAvailableAvailabilityTypes = () => {
    const types: { value: string; label: string }[] = [{ value: 'IN_STOCK', label: 'In Stock' }]
    if (store?.acceptsPreOrders) {
      types.push({ value: 'PREORDER', label: 'Pre-order' })
    }
    if (store?.acceptsBackOrders) {
      types.push({ value: 'BACKORDER', label: 'Backorder' })
    }
    return types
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
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 9l-.732-2.28A2 2 0 0115.567 7H18a2 2 0 012 2v5a2 2 0 01-2 2h-5l-1 1-1-1H9a2 2 0 01-2-2V7a2 2 0 012-2h2.432l1.132 2.707c.77 1.333-.192 2.541-1.732 3z" />
                </svg>
              </div>
              <h3 className="text-lg font-medium text-gray-900 mb-2">Complete Your Store Setup</h3>
              <p className="text-gray-600 mb-6">
                You need to set up your store and select a category before managing products.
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

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-8">
          <button
            onClick={() => router.push('/dashboard/vendor/products')}
            className="text-blue-600 hover:text-blue-800 mb-4 inline-flex items-center"
          >
            ← Back to Products
          </button>
          <h1 className="text-3xl font-bold text-gray-900">Edit Product</h1>
          <p className="text-gray-600 mt-2">Update your product information</p>
        </div>

        <Card>
          <CardHeader>
            <h2 className="text-xl font-semibold text-gray-900">Product Information</h2>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-6">
              <div>
                <label htmlFor="name" className="block text-sm font-medium text-gray-700 mb-2">
                  Product Name *
                </label>
                <Input
                  id="name"
                  name="name"
                  type="text"
                  required
                  value={formData.name}
                  onChange={handleChange}
                  placeholder="Enter product name"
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
                  placeholder="Describe your product"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="price" className="block text-sm font-medium text-gray-700 mb-2">
                    Price (GHS) *
                  </label>
                  <Input
                    id="price"
                    name="price"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={formData.price}
                    onChange={handleChange}
                    placeholder="0.00"
                  />
                </div>
                <div>
                  <label htmlFor="stock" className="block text-sm font-medium text-gray-700 mb-2">
                    Stock Quantity *
                  </label>
                  <Input
                    id="stock"
                    name="stock"
                    type="number"
                    min="0"
                    required
                    value={formData.stock}
                    onChange={handleChange}
                    placeholder="0"
                  />
                </div>
                <div>
                  <label htmlFor="lowStockThreshold" className="block text-sm font-medium text-gray-700 mb-2">
                    Low Stock Threshold
                  </label>
                  <Input
                    id="lowStockThreshold"
                    name="lowStockThreshold"
                    type="number"
                    min="0"
                    value={formData.lowStockThreshold}
                    onChange={handleChange}
                    placeholder="5"
                  />
                  <p className="text-xs text-gray-500 mt-1">Alert when stock falls to this level</p>
                </div>
              </div>

              <div>
                <label htmlFor="availabilityType" className="block text-sm font-medium text-gray-700 mb-2">
                  Availability Type
                </label>
                <select
                  id="availabilityType"
                  name="availabilityType"
                  value={formData.availabilityType}
                  onChange={handleChange}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                >
                  {getAvailableAvailabilityTypes().map(type => (
                    <option key={type.value} value={type.value}>
                      {type.label}
                    </option>
                  ))}
                </select>
              </div>

              {formData.availabilityType === 'PREORDER' && (
                <div className="space-y-4 p-4 bg-blue-50 border border-blue-200 rounded-lg">
                  <h4 className="text-sm font-medium text-blue-900">Pre-order Information</h4>
                  <div>
                    <label htmlFor="expectedArrivalDate" className="block text-xs text-gray-600 mb-1">
                      Expected Arrival Date
                    </label>
                    <Input
                      id="expectedArrivalDate"
                      name="expectedArrivalDate"
                      type="date"
                      value={formData.expectedArrivalDate}
                      onChange={handleChange}
                      className="w-full"
                    />
                    <p className="text-xs text-gray-500 mt-1">Optional — leave blank if there is no fixed arrival date</p>
                  </div>
                  {errors.expectedArrivalDate && (
                    <div className="text-red-600 text-sm">{errors.expectedArrivalDate}</div>
                  )}
                  <div>
                    <label htmlFor="estimatedFulfillmentDays" className="block text-xs text-gray-600 mb-1">
                      Estimated Fulfillment Days
                    </label>
                    <Input
                      id="estimatedFulfillmentDays"
                      name="estimatedFulfillmentDays"
                      type="number"
                      min="1"
                      value={formData.estimatedFulfillmentDays}
                      onChange={handleChange}
                      placeholder="e.g., 7"
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label htmlFor="preOrderNotes" className="block text-xs text-gray-600 mb-1">
                      Pre-order Notes
                    </label>
                    <textarea
                      id="preOrderNotes"
                      name="preOrderNotes"
                      rows={2}
                      value={formData.preOrderNotes}
                      onChange={handleChange}
                      placeholder="Additional information about the pre-order"
                      className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                    />
                  </div>
                </div>
              )}

              {formData.availabilityType === 'BACKORDER' && (
                <div className="space-y-4 p-4 bg-amber-50 border border-amber-200 rounded-lg">
                  <h4 className="text-sm font-medium text-amber-900">Backorder Information</h4>
                  <div>
                    <label htmlFor="expectedRestockDate" className="block text-xs text-gray-600 mb-1">
                      Expected Restock Date
                    </label>
                    <Input
                      id="expectedRestockDate"
                      name="expectedRestockDate"
                      type="date"
                      required
                      value={formData.expectedRestockDate}
                      onChange={handleChange}
                      className="w-full"
                    />
                  </div>
                  {errors.expectedRestockDate && (
                    <div className="text-red-600 text-sm">{errors.expectedRestockDate}</div>
                  )}
                  <div>
                    <label htmlFor="backOrderNotes" className="block text-xs text-gray-600 mb-1">
                      Backorder Notes
                    </label>
                    <textarea
                      id="backOrderNotes"
                      name="backOrderNotes"
                      rows={2}
                      value={formData.backOrderNotes}
                      onChange={handleChange}
                      placeholder="Additional information about the backorder"
                      className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="costPrice" className="block text-sm font-medium text-gray-700 mb-2">
                    Cost Price (Optional)
                  </label>
                  <Input
                    id="costPrice"
                    name="costPrice"
                    type="number"
                    step="0.01"
                    min="0"
                    value={formData.costPrice}
                    onChange={handleChange}
                    placeholder="What you pay for it"
                  />
                  {costAbovePrice ? (
                    <p className="text-xs text-amber-700 mt-1">
                      Warning: the cost is higher than the selling price.
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="salesPrice" className="block text-sm font-medium text-gray-700 mb-2">
                    Sales Price (Optional)
                  </label>
                  <Input
                    id="salesPrice"
                    name="salesPrice"
                    type="number"
                    step="0.01"
                    min="0"
                    value={formData.salesPrice}
                    onChange={handleChange}
                    placeholder="Discounted price"
                  />
                </div>
                <div>
                  <label htmlFor="dealsPrice" className="block text-sm font-medium text-gray-700 mb-2">
                    Deals Price (Optional)
                  </label>
                  <Input
                    id="dealsPrice"
                    name="dealsPrice"
                    type="number"
                    step="0.01"
                    min="0"
                    value={formData.dealsPrice}
                    onChange={handleChange}
                    placeholder="Promotional price"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="brandId" className="block text-sm font-medium text-gray-700 mb-2">
                  Brand (Optional)
                </label>
                <select
                  id="brandId"
                  name="brandId"
                  value={formData.brandId}
                  onChange={handleChange}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
                >
                  <option value="">Select a brand (optional)</option>
                  {brands.map(brand => (
                    <option key={brand.id} value={brand.id}>{brand.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Product Categories * (Max 3)
                </label>
                <SearchableCategorySelector
                  categories={categories || []}
                  selectedCategoryIds={formData.categoryIds || []}
                  onChange={handleCategoryChange}
                  maxCategories={3}
                  placeholder="Search product categories..."
                />
              </div>

              <ImageUpload
                value={formData.imageUrls}
                onChange={(urls) => setFormData(prev => ({ ...prev, imageUrls: urls }))}
                folder="products"
                maxFiles={10}
                maxSizeMB={5}
                label="Product Images"
                hint="Upload high-quality images of your product. The first image will be used as the main product image."
              />

              <div>
                <div className="flex items-center justify-between mb-3">
                  <label className="block text-sm font-medium text-gray-700">
                    Product Variants (Optional)
                  </label>
                  <Button type="button" variant="outline" size="sm" onClick={addVariant}>
                    + Add Variant
                  </Button>
                </div>
                {formData.variants.length > 0 && (
                  <div className="space-y-3">
                    {formData.variants.map((variant, index) => (
                      <div key={variant.id || index} className="p-4 border border-gray-200 rounded-lg bg-gray-50">
                        <div className="flex items-center justify-between mb-3">
                          <span className="text-sm font-medium text-gray-700">Variant {index + 1}</span>
                          <Button type="button" variant="danger" size="sm" onClick={() => removeVariant(index)}>
                            Remove
                          </Button>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs text-gray-600 mb-1">Color</label>
                            <Input
                              type="text"
                              value={variant.color || ''}
                              onChange={(e) => updateVariant(index, 'color', e.target.value)}
                              placeholder="e.g., Red, Blue"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-600 mb-1">Size</label>
                            <Input
                              type="text"
                              value={variant.size || ''}
                              onChange={(e) => updateVariant(index, 'size', e.target.value)}
                              placeholder="e.g., 30ml, 1kg, One Size"
                              list="size-options"
                            />
                            <datalist id="size-options">
                              {SIZE_OPTIONS.map(size => (
                                <option key={size} value={size} />
                              ))}
                            </datalist>
                          </div>
                          <div>
                            <label className="block text-xs text-gray-600 mb-1">Age</label>
                            <select
                              value={variant.age || ''}
                              onChange={(e) => updateVariant(index, 'age', e.target.value)}
                              className="w-full px-2 py-1 text-sm border border-gray-300 rounded-md"
                            >
                              <option value="">Select age range</option>
                              {AGE_OPTIONS.map(age => (
                                <option key={age} value={age}>{age}</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs text-gray-600 mb-1">SKU</label>
                            <Input
                              type="text"
                              value={variant.sku || ''}
                              onChange={(e) => updateVariant(index, 'sku', e.target.value)}
                              placeholder="Stock keeping unit"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-600 mb-1">Stock</label>
                            <Input
                              type="number"
                              min="0"
                              value={variant.stock !== undefined ? variant.stock : ''}
                              onChange={(e) => updateVariant(index, 'stock', parseInt(e.target.value) || 0)}
                              placeholder="0"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-600 mb-1">Price (optional)</label>
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              value={variant.price !== undefined ? variant.price : ''}
                              onChange={(e) => updateVariant(index, 'price', parseFloat(e.target.value) || 0)}
                              placeholder="Uses product price if left blank"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-600 mb-1">Cost price (optional)</label>
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              value={variant.costPrice !== null && variant.costPrice !== undefined ? variant.costPrice : ''}
                              onChange={(e) => updateVariant(index, 'costPrice', e.target.value === '' ? null : parseFloat(e.target.value))}
                              placeholder="Uses product cost if left blank"
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="border-t border-gray-200 pt-4">
                <Toggle
                  label="Mark as non-returnable"
                  description="Customers will not be able to return this product once purchased."
                  checked={!formData.isReturnable}
                  onChange={(checked) => setFormData(prev => ({ ...prev, isReturnable: !checked }))}
                />
              </div>

              <div className="border-t border-gray-200 pt-6 mb-6">
                <h3 className="text-sm font-semibold text-gray-700 mb-3">Link to Services</h3>
                <p className="text-xs text-slate-500 mb-3">
                  Link this product to booking-enabled services from your store. Customers can book the service directly from the product page.
                </p>

                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Available Services <span className="text-slate-400 text-xs font-normal">(booking enabled, same store)</span>
                  </label>
                  {servicesLoading ? (
                    <Skeleton className="h-8 w-32 rounded" />
                  ) : availableServices.length === 0 ? (
                    <p className="text-xs text-slate-500">No booking-enabled services found for your store.</p>
                  ) : (
                    <div className="space-y-2">
                      {availableServices
                        .filter((s) => !linkedServiceIds.has(s.id))
                        .map((s) => (
                          <div key={s.id} className="flex items-center gap-3 px-3 py-2 border border-slate-200 rounded-lg bg-white">
                            <div className="flex-1">
                              <div className="text-sm font-medium text-slate-900">{s.title}</div>
                              <div className="text-xs text-slate-500">Deposit {formatPrice(s.depositAmount)} · {s.startingPrice === 0 ? 'Custom quote' : formatPrice(s.startingPrice)}</div>
                            </div>
                            <select
                              value={newLinkServiceId === s.id ? '' : ''}
                              onChange={(e) => setNewLinkServiceId(e.target.value || null)}
                              className="w-32 px-2 py-1 text-xs border border-slate-300 rounded-md"
                            >
                              <option value="">Select label</option>
                              <option value="Book installation">Book installation</option>
                              <option value="Book setup">Book setup</option>
                              <option value="Book consultation">Book consultation</option>
                            </select>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={newLinkServiceId !== s.id || !newLinkLabel.trim()}
                              onClick={handleAddLink}
                            >
                              Add
                            </Button>
                          </div>
                        ))}
                    </div>
                  )}
                  {newLinkServiceId && (
                    <div className="mt-2 flex items-center gap-2">
                      <Input
                        value={newLinkLabel}
                        onChange={(e) => setNewLinkLabel(e.target.value)}
                        placeholder="Custom label (e.g. Book installation)"
                        className="flex-1"
                      />
                      <Button type="button" size="sm" onClick={handleAddLink} disabled={!newLinkLabel.trim()}>
                        Add Link
                      </Button>
                    </div>
                  )}
                </div>

                {serviceLinks.length > 0 && (
                  <div className="mt-4">
                    <label className="block text-sm font-medium text-gray-700 mb-2">Linked Services</label>
                    <div className="space-y-2">
                      {serviceLinks.map((l) => {
                        const service = availableServices.find((s) => s.id === l.serviceId)
                        return (
                          <div key={l.serviceId} className="flex items-center gap-3 px-3 py-2 border border-slate-200 rounded-lg bg-white">
                            <div className="flex-1">
                              <div className="text-sm font-medium text-slate-900">{service?.title || 'Service'}</div>
                              <div className="text-xs text-slate-500">{service?.slug}</div>
                            </div>
                            <Input
                              value={linkEdits[l.serviceId] ?? l.label}
                              onChange={(e) => handleLinkLabelChange(l.serviceId, e.target.value)}
                              placeholder="Label"
                              className="w-48 text-xs border border-slate-300 rounded-md"
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => handleRemoveLink(l.serviceId)}
                            >
                              Remove
                            </Button>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>

              {errors.general && (
                <div className="text-red-600 text-sm">{errors.general}</div>
              )}

              <div className="flex justify-end space-x-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => router.push('/dashboard/vendor/products')}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? 'Updating Product...' : 'Update Product'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
