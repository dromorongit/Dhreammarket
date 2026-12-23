'use client'

import Image from 'next/image'
import { useState, useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { Card, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton } from '@/components/Skeleton'
import { formatPrice } from '@/lib/currency'
import { truncateVendorName } from '@/lib/utils'
import WishlistButton from '@/components/WishlistButton'
import { getVendorBadgeInfo } from '@/lib/vendor-badge'
import { getOptimizedCloudinaryUrl } from '@/lib/cloudinary-image'
import { dispatchCartUpdate, handleAuthRedirect, logCartRequest } from '@/lib/CartContext'
import ScrollableRow from '@/components/ScrollableRow'
import { MdVerified } from 'react-icons/md'
import NonReturnableBadge from '@/components/NonReturnableBadge'
import { FiShoppingCart, FiChevronRight, FiStar, FiMinus, FiPlus, FiPhone } from 'react-icons/fi'
import { event } from '@/lib/gtag'
import { AISimilar } from '@/components/ai'
import { AICrossSelling } from '@/components/ai'
import { getTelLink, formatGhanaPhoneNumber } from '@/lib/phone'
import { addRecentlyViewed } from '@/lib/recently-viewed'
import DhreamSellerBadge from '@/components/DhreamSellerBadge'
import { SellerTrustStrip } from '@/components/trust/SellerTrustStrip'
import { TrustTierBadge } from '@/components/trust/TrustTierBadge'
import type { SellerTrustProfile } from '@/lib/trust/types'

interface ProductImage {
  id: string
  url: string
  alt: string | null
  mediaType?: string
}

interface ProductVariant {
  id: string
  color: string | null
  size: string | null
  age: string | null
  sku: string | null
  stock: number
  reservedQuantity: number
  price: number | null
  active: boolean
}

interface ProductReview {
  id: string
  rating: number
  comment: string | null
  createdAt: string
  isVerifiedPurchase: boolean
  reviewer: string
}

interface User {
  id: string
  role: string
  email: string
}

interface ProductData {
  id: string
  name: string
  description: string | null
  price: number
  reservedQuantity: number
  availabilityType: string | null
  expectedArrivalDate: string | null
  expectedRestockDate: string | null
  preOrderNotes: string | null
  backOrderNotes: string | null
  salesPrice: number | null
  dealsPrice: number | null
  category: {
    id: string
    name: string
  } | null
  store: {
    id: string
    slug: string | null
    name: string
    isVerified: boolean
    badgeTier: string | null
    logo: string | null
    mainPhoneNumber: string | null
  } | null
  brandRelation: {
    id: string
    name: string
    slug: string
    logo: string | null
  } | null
  brand: string | null
  images: ProductImage[]
  variants: ProductVariant[]
  averageRating: number
  reviewCount: number
  stock: number
}

interface ReviewsResponse {
  reviews: ProductReview[]
  averageRating: number
  totalReviews: number
}

function getAvailabilityStatus(availabilityType: string | null, stock: number): string {
  if (availabilityType === 'PREORDER' || availabilityType === 'BACKORDER') {
    return 'https://schema.org/PreOrder'
  }
  return stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock'
}

function getStockBadge(availabilityType: string | null, stock: number): { label: string; variant: 'success' | 'danger' | 'info' | 'warning' } {
  if (availabilityType === 'PREORDER') {
    return { label: 'Pre-Order', variant: 'info' }
  }
  if (availabilityType === 'BACKORDER') {
    return { label: 'Backorder', variant: 'warning' }
  }
  return stock > 0 ? { label: 'In Stock', variant: 'success' } : { label: 'Out of Stock', variant: 'danger' }
}

function getVendorBadgeColor(badgeTier: string | null | undefined, isVerified: boolean): { color: string; tooltip: string } | null {
  if (badgeTier === 'PREMIUM') {
    return { color: '#D4AF37', tooltip: 'Premium Vendor' }
  }
  if (badgeTier === 'PLATINUM') {
    return { color: '#A8A9AD', tooltip: 'Platinum Vendor' }
  }
  if (badgeTier === 'TRUSTED' || isVerified) {
    return { color: '#1E40AF', tooltip: 'Verified Vendor' }
  }
  return null
}

function renderStars(rating: number, size: 'sm' | 'md' = 'md'): React.ReactNode {
  return Array.from({ length: 5 }).map((_, i) => (
    <FiStar
      key={i}
      className={`${size === 'sm' ? 'w-3 h-3' : 'w-4 h-4'} ${i < Math.floor(rating) ? 'text-premium-gold fill-current' : 'text-slate-300'}`}
    />
  ))
}

interface RelatedProductForRail {
  id: string
  slug: string | null
  name: string
  price: number
  salesPrice: number | null
  dealsPrice: number | null
  stock: number
  availabilityType: string | null
  isReturnable: boolean
  images: Array<{ id: string; url: string; alt: string | null; mediaType?: string }>
  store: { id: string; name: string; slug: string | null; isVerified: boolean; badgeTier: string | null }
  category: { id: string; name: string; slug: string | null } | null
}

interface ProductClientProps {
  vendorProducts: RelatedProductForRail[]
  relatedProducts: RelatedProductForRail[]
  linkedServices: Array<{
    label: string
    sortOrder: number
    service: {
      id: string
      slug: string
      title: string
      startingPrice: number
      depositAmount: number
      thumbnail: string | null
      bookingEnabled: boolean
    }
  }>
}

function RailProductCard({ product }: { product: RelatedProductForRail }) {
  const effectivePrice = product.dealsPrice ?? product.salesPrice ?? product.price
  const hasDiscount = (product.dealsPrice ?? product.salesPrice) != null && product.price > effectivePrice

  return (
    <Link href={`/marketplace/product/${product.slug ?? product.id}`} className="snap-start flex-shrink-0 w-[calc(50%-8px)] sm:w-[calc(25%-12px)] lg:w-[calc(20%-12px)]">
      <Card variant="elevated" className="group flex flex-col overflow-hidden h-full border border-gold/20 hover:border-gold/50 transition-all duration-300 hover:shadow-xl hover:-translate-y-1 p-0">
        <div className="relative aspect-[4/3] bg-slate-100 overflow-hidden -m-px">
          {product.images?.[0] ? (
            <Image
              src={getOptimizedCloudinaryUrl(product.images[0].url, 400)}
              alt={product.images[0].alt || product.name}
              className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              fill
              loading="lazy"
             unoptimized />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-100">
              <svg className="w-8 h-8 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </div>
          )}
        </div>
        <div className="p-2 space-y-1 flex-1 flex flex-col">
          <h3 className="text-xs font-semibold text-deep-navy line-clamp-2 group-hover:text-royal-blue transition-colors leading-tight">
            {product.name}
          </h3>
          <div className="flex items-baseline gap-1.5 flex-wrap">
            <span className="text-[11px] font-bold text-royal-blue">{formatPrice(effectivePrice)}</span>
            {hasDiscount && (
              <span className="text-[10px] text-slate-400 line-through">{formatPrice(product.price)}</span>
            )}
          </div>
          {product.store && (
            <p className="text-[10px] text-slate-500 truncate">{product.store.name}</p>
          )}
          <NonReturnableBadge isReturnable={product.isReturnable} />
        </div>
      </Card>
    </Link>
  )
}

export default function ProductClient({ vendorProducts = [], relatedProducts = [], linkedServices = [] }: ProductClientProps) {
  const params = useParams()
  const productId = params!.id as string

  const [addingToCart, setAddingToCart] = useState(false)
  const [selectedImage, setSelectedImage] = useState<string | null>(null)
  const [selectedVariant, setSelectedVariant] = useState<ProductVariant | null>(null)
  const [selectedAttributes, setSelectedAttributes] = useState<Record<string, string | null>>({})
  const [quantity, setQuantity] = useState(1)
  const [activeTab, setActiveTab] = useState<'description' | 'reviews'>('description')
  const [showFullDescription, setShowFullDescription] = useState(false)
  const [showFloatingCTA, setShowFloatingCTA] = useState(false)
  const [user, setUser] = useState<User | null>(null)
  const [canReviewProduct, setCanReviewProduct] = useState(false)
  const [eligibilityReason, setEligibilityReason] = useState<string | null>(null)
  const [showReviewForm, setShowReviewForm] = useState(false)
  const [reviewRating, setReviewRating] = useState(5)
  const [reviewComment, setReviewComment] = useState('')
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [submittingReview, setSubmittingReview] = useState(false)
  const [vendorTrust, setVendorTrust] = useState<{
    memberSince: string
    completedOrders: number
    vendorCancelledCount: number
    vendorCancellationRate: number | null
    isNewSeller: boolean
    verifiedPurchaseReviewCount: number
  } | null>(null)
  const [trustProfile, setTrustProfile] = useState<SellerTrustProfile | null>(null)
  const [nextSlots, setNextSlots] = useState<Record<string, string | null>>({})

  const addToCartButtonRef = useRef<HTMLButtonElement>(null)

  const { data: productData, isPending: productPending, error: productError } = useQuery({
    queryKey: ['product', productId],
    queryFn: async () => {
      try {
        const response = await fetch(`/api/products/${productId}`)
        if (!response.ok) {
          const errorData = await response.json()
          throw new Error(errorData.error ?? 'Failed to load product')
        }
        return response.json()
      } catch (error) {
        console.error('Error fetching product:', error)
        throw error
      }
    },
  })

  const product = productData?.product ?? null

  useEffect(() => {
    if (product?.images?.length > 0) {
      setSelectedImage(product.images[0].url)
    } else {
      setSelectedImage(null)
    }
    if (product?.variants?.length > 0) {
      const activeVariants = product.variants.filter((v: ProductVariant) => v.active)
      const inStockVariant = activeVariants.find((v: ProductVariant) => (v.stock - (v.reservedQuantity || 0)) > 0)
      const selected = inStockVariant ?? activeVariants[0] ?? null
      setSelectedVariant(selected)
      if (selected) {
        setSelectedAttributes({
          color: selected.color,
          size: selected.size,
          age: selected.age,
        })
      }
    } else {
      setSelectedVariant(null)
    }
  }, [product])

  useEffect(() => {
    if (product?.id) {
      fetch('/api/recently-viewed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityType: 'PRODUCT', entityId: product.id }),
      }).catch(() => {})
      addRecentlyViewed(product.id)
    }
  }, [product?.id])

  useEffect(() => {
    const fetchNextSlots = async () => {
      const now = new Date()
      now.setHours(0, 0, 0, 0)
      const end = new Date(now)
      end.setDate(now.getDate() + 1)
      const next: Record<string, string | null> = {}
      await Promise.all(
        linkedServices.map(async (ls) => {
          try {
            const res = await fetch(
              `/api/booking-slots/availability?serviceId=${encodeURIComponent(ls.service.id)}&fromDate=${now.toISOString()}&toDate=${end.toISOString()}`
            )
            if (res.ok) {
              const data = await res.json()
              const slot = (data.slots || []).find((s: any) => s.isAvailable)
              next[ls.service.id] = slot ? slot.startAt : null
            }
          } catch {
            next[ls.service.id] = null
          }
        })
      )
      setNextSlots(next)
    }
    if (linkedServices.length > 0) {
      fetchNextSlots()
    }
  }, [linkedServices])

  useEffect(() => {
    const vendorId = product?.store?.slug ?? product?.store?.id
    if (!vendorId) return
    let cancelled = false
    fetch(`/api/vendors/${vendorId}`)
      .then((res) => (res.ok ? res.json() : Promise.resolve({ vendor: null })))
      .then((data) => {
        if (cancelled || !data?.vendor) return
        setVendorTrust({
          memberSince: data.vendor.memberSince ?? data.vendor.createdAt,
          completedOrders: data.vendor.completedOrders ?? 0,
          vendorCancelledCount: data.vendor.vendorCancelledCount ?? 0,
          vendorCancellationRate: data.vendor.vendorCancellationRate ?? null,
          isNewSeller: data.vendor.isNewSeller ?? true,
          verifiedPurchaseReviewCount: data.vendor.verifiedPurchaseReviewCount ?? 0,
        })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [product?.store?.slug, product?.store?.id])

  useEffect(() => {
    const storeId = product?.store?.id
    if (!storeId) return
    let cancelled = false
    fetch(`/api/trust/sellers/${encodeURIComponent(storeId)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('not found')
        return res.json()
      })
      .then((json) => {
        if (cancelled) return
        setTrustProfile(json as SellerTrustProfile)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [product?.store?.id])

  const { data: wishlistData } = useQuery({
    queryKey: ['wishlist', 'status', productId],
    queryFn: async () => {
      try {
        const response = await fetch(`/api/wishlist/check?productIds=${productId}`)
        if (!response.ok) throw new Error('Failed to fetch wishlist status')
        const data = await response.json()
        return data.productIds ?? []
      } catch (error) {
        console.error('Error fetching wishlist status:', error)
        throw error
      }
    },
    enabled: !!productId,
  })

  const reviews = productData?.product?.reviews ?? []

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        setShowFloatingCTA(!entry.isIntersecting)
      },
      { threshold: 0 }
    )
    if (addToCartButtonRef.current) {
      observer.observe(addToCartButtonRef.current)
    }
    return () => observer.disconnect()
  }, [])

  const addToCart = async () => {
    if (!product) return

    setAddingToCart(true)
    try {
      logCartRequest('POST /api/cart (product-client addToCart)')
      const response = await fetch('/api/cart', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          productId: product.id,
          quantity,
          productVariantId: selectedVariant?.id,
        }),
      })

      if (response.status === 401) {
        handleAuthRedirect()
        return
      }

      if (response.ok) {
        dispatchCartUpdate()
        event({ action: 'add_to_cart', category: 'ecommerce', label: product.name, value: product.price })
        alert('Product added to cart!')
      } else {
        const error = await response.json()
        alert(error.error ?? 'Failed to add to cart')
      }
    } catch {
      alert('Error adding to cart')
    } finally {
      setAddingToCart(false)
    }
  }

  const handleQuantityChange = (newQuantity: number) => {
    const availableStock = product ? product.stock - (product.reservedQuantity || 0) : 0
    const actualMax = selectedVariant ? selectedVariant.stock - (selectedVariant.reservedQuantity || 0) : availableStock
    const minQty = 1
    const maxQty = Math.max(minQty, actualMax)
    setQuantity(Math.min(Math.max(minQty, newQuantity), maxQty))
  }

  const queryClient = useQueryClient()

  const fetchUser = async () => {
    try {
      const res = await fetch('/api/auth/me')
      if (res.ok) {
        const data = await res.json()
        setUser(data.user || null)
      }
    } catch (e) {
      console.error('Failed to fetch user:', e)
    }
  }

  const checkCanReviewProduct = async () => {
    if (!productId) return
    try {
      const response = await fetch(`/api/products/${productId}/reviews?checkEligibility=true`)
      if (response.ok) {
        const data = await response.json()
        setCanReviewProduct(data.canReview || false)
        setEligibilityReason(data.reason || null)
      }
    } catch (err) {
      console.error(err)
    }
  }

  const submitProductReview = async () => {
    if (!productId || !reviewComment.trim()) return
    try {
      setSubmittingReview(true)
      setReviewError(null)
      const response = await fetch(`/api/products/${productId}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating: reviewRating, comment: reviewComment.trim() }),
      })
      if (response.ok) {
        setReviewComment('')
        setReviewRating(5)
        setShowReviewForm(false)
        queryClient.invalidateQueries({ queryKey: ['product', productId] })
        checkCanReviewProduct()
      } else {
        const errorData = await response.json()
        setReviewError(errorData.error || 'Failed to submit review')
      }
    } catch (err) {
      setReviewError('Failed to submit review')
      console.error(err)
    } finally {
      setSubmittingReview(false)
    }
  }

  useEffect(() => {
    fetchUser()
  }, [])

  useEffect(() => {
    if (user && user.role === 'CUSTOMER' && productId) {
      checkCanReviewProduct()
    } else {
      setCanReviewProduct(false)
      setEligibilityReason(null)
    }
  }, [user, productId])

  if (productPending) {
    return (
      <div className="min-h-screen bg-[#F8F9FC] py-6 md:py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col md:flex-row gap-6 md:gap-8">
            <div className="w-full md:w-[55%]">
              <Skeleton className="aspect-square rounded-xl md:rounded-2xl" />
              <div className="flex gap-2 mt-4 overflow-x-auto">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="w-16 h-16 md:w-20 md:h-20 rounded-lg flex-shrink-0" />
                ))}
              </div>
            </div>
            <div className="w-full md:w-[45%]">
              <div className="space-y-4">
                <Skeleton className="h-6 w-24" />
                <Skeleton className="h-8 md:h-10 w-3/4" />
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-10 md:h-12 w-32" />
                <Skeleton className="h-6 w-20" />
                <Skeleton className="h-20 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (productError || !product) {
    return (
      <div className="min-h-screen bg-[#F8F9FC] flex items-center justify-center py-12 px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent>
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-rose-100 flex items-center justify-center">
              <svg className="w-8 h-8 text-rose-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.553 0 2.51-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.466 0L3.34 16c-.771 1.333.192 3 1.732 3z" />
              </svg>
            </div>
            <h2 className="text-xl md:text-2xl font-bold text-[#0F1F3D] mb-2">Product Not Found</h2>
            <p className="text-slate-600 mb-6">{productError?.message ?? "The product you're looking for doesn't exist."}</p>
            <Link href="/marketplace">
              <Button variant="primary" size="md" fullWidth>Back to Marketplace</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    )
  }

  const availableStock = product.stock - (product.reservedQuantity || 0)
  const variantStock = selectedVariant ? selectedVariant.stock - (selectedVariant.reservedQuantity || 0) : availableStock
  const effectivePrice = selectedVariant?.price ?? product.dealsPrice ?? product.salesPrice ?? product.price
  const hasDeal = !!product.dealsPrice && product.dealsPrice < product.price
  const hasSale = !!product.salesPrice && product.salesPrice < product.price && !hasDeal
  const stockBadge = getStockBadge(product.availabilityType, availableStock)

  const descriptionPreview = product.description && product.description.length > 150
    ? product.description.substring(0, 150).trim() + '...'
    : product.description ?? ''

  const currentImageIndex = (product.images as ProductImage[])?.findIndex(img => img.url === selectedImage) ?? 0
  const totalImages = product.images?.length ?? 0

  return (
    <div className="min-h-screen bg-[#F8F9FC] pb-20 md:pb-12">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 md:py-8">
        <nav className="flex items-center gap-1 text-xs md:text-sm mb-4 md:mb-6 overflow-x-auto">
          <Link href="/" className="text-slate-600 hover:text-[#1E40AF] whitespace-nowrap">Home</Link>
          <FiChevronRight className="w-3 h-3 md:w-4 md:h-4 text-slate-400 flex-shrink-0" />
          <Link href="/marketplace" className="text-slate-600 hover:text-[#1E40AF] whitespace-nowrap">Marketplace</Link>
          <FiChevronRight className="w-3 h-3 md:w-4 md:h-4 text-slate-400 flex-shrink-0" />
          {product.category && (
            <>
              <Link href={`/marketplace?category=${product.category.id}`} className="text-slate-600 hover:text-[#1E40AF] whitespace-nowrap">
                {product.category.name}
              </Link>
              <FiChevronRight className="w-3 h-3 md:w-4 md:h-4 text-slate-400 flex-shrink-0" />
            </>
          )}
          <span className="text-[#0F1F3D] font-medium truncate max-w-[150px] md:max-w-xs">
            {product.name}
          </span>
        </nav>

        <div className="flex flex-col md:flex-row md:gap-8">
          <div className="w-full md:w-[55%]">
            <div className="relative bg-white rounded-xl md:rounded-2xl shadow-lg overflow-hidden mb-4">
              {selectedImage ? (
                <>
                  <div className="relative aspect-square">
                    {(() => {
                      const currentMedia = product.images?.find((img: ProductImage) => img.url === selectedImage)
                      const isVideo = currentMedia?.mediaType === 'video'
                      if (isVideo) {
                        return (
                          <video
                            src={selectedImage}
                            className="w-full h-full object-contain"
                            controls
                            playsInline
                            preload="metadata"
                            aria-label={product.name}
                          />
                        )
                      }
                      return (
                        <Image
                          src={selectedImage}
                          alt={product.name}
                          className="object-contain"
                          fill
                          priority
                          sizes="(max-width: 768px) 100vw, 55vw"
                        />
                      )
                    })()}
                  </div>
                  {totalImages > 1 && (
                    <div className="absolute bottom-3 right-3 bg-black/60 text-white text-xs px-2 py-1 rounded-full">
                      {currentImageIndex + 1} / {totalImages}
                    </div>
                  )}
                </>
              ) : (
                <div className="aspect-square bg-slate-100 flex items-center justify-center">
                  <svg className="w-16 h-16 md:w-20 md:h-20 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                </div>
              )}
            </div>

            {product.images && product.images.length > 1 && (
              <div className="flex gap-2 overflow-x-auto scrollbar-hide pb-2 md:flex-wrap md:pb-0">
                {product.images.map((img: ProductImage) => {
                  const isVideo = img.mediaType === 'video'
                  return (
                    <button
                      key={img.id}
                      onClick={() => setSelectedImage(img.url)}
                      className={`w-16 h-16 md:w-20 md:h-20 rounded-lg md:rounded-xl overflow-hidden border-2 flex-shrink-0 ${
                        selectedImage === img.url ? 'border-[#1E40AF]' : 'border-slate-200'
                      }`}
                    >
                      {isVideo ? (
                        <div className="w-full h-full bg-slate-100 flex items-center justify-center relative">
                          <svg className="w-6 h-6 text-slate-500" fill="currentColor" viewBox="0 0 24 24">
                            <path d="M8 5v14l11-7z" />
                          </svg>
                        </div>
                      ) : (
                        <Image
                          src={img.url}
                          alt={img.alt ?? product.name}
                          className="object-cover"
                          width={80}
                          height={80}
                        />
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <div className="w-full md:w-[45%] mt-6 md:mt-0">
            <div className="md:sticky md:top-24">
              {product.category && (
                <Badge variant="info" size="sm" className="mb-3">
                  {product.category.name}
                </Badge>
              )}

              <h1 className="text-2xl md:text-3xl font-bold text-[#0F1F3D] mb-3">
                {product.name}
              </h1>

              <div className="flex items-center gap-2 mb-4">
                <div className="flex items-center gap-1">
                  {renderStars(product.averageRating, 'sm')}
                </div>
                <span className="text-sm text-slate-600">
                  ({product.reviewCount} {product.reviewCount === 1 ? 'review' : 'reviews'})
                </span>
                <button
                  onClick={() => {
                    setActiveTab('reviews')
                    const reviewsSection = document.getElementById('reviews-tab')
                    reviewsSection?.scrollIntoView({ behavior: 'smooth' })
                  }}
                  className="text-xs text-[#1E40AF] hover:underline ml-1"
                >
                  See all reviews
                </button>
              </div>

              <div className="flex items-center gap-2 mb-4">
                <WishlistButton productId={product.id} initialIsWishlisted={wishlistData?.includes(product.id) ?? false} size="md" />
              </div>

              <div className="mb-4">
                {hasDeal ? (
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-2xl md:text-3xl font-bold text-[#1E40AF]">
                      {formatPrice(effectivePrice)}
                    </span>
                    <span className="text-base md:text-lg text-slate-500 line-through">
                      {formatPrice(product.price)}
                    </span>
                    <Badge variant="premium" size="sm">DEAL</Badge>
                  </div>
                ) : hasSale ? (
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-2xl md:text-3xl font-bold text-[#1E40AF]">
                      {formatPrice(effectivePrice)}
                    </span>
                    <span className="text-base md:text-lg text-slate-500 line-through">
                      {formatPrice(product.price)}
                    </span>
                    <Badge variant="warning" size="sm">SALE</Badge>
                  </div>
                ) : (
                  <span className="text-2xl md:text-3xl font-bold text-[#1E40AF]">
                    {formatPrice(effectivePrice)}
                  </span>
                )}
              </div>

<Badge variant={stockBadge.variant} size="sm" className="mb-4">
                  {stockBadge.label}
                </Badge>

{product.availabilityType === 'PREORDER' && (() => {
    const arrivalDate = product.expectedArrivalDate ? new Date(product.expectedArrivalDate) : null
    const hasValidDate = arrivalDate && !isNaN(arrivalDate.getTime())
    return hasValidDate ? (
      <p className="text-xs text-blue-600 mb-4">
        Expected {arrivalDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
      </p>
    ) : (
      <p className="text-xs text-blue-600 mb-4">Available for pre-order</p>
    )
  })()}

                {stockBadge.variant === 'success' && availableStock > 0 && (
                 <p className="text-sm text-gray-500 mt-1">{availableStock} items available</p>
               )}

               {linkedServices.length > 0 && (
                 <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4">
                   <h3 className="text-sm font-semibold text-amber-900 mb-3">Book a Service with this Product</h3>
                   <div className="space-y-3">
                     {linkedServices.map((ls) => {
                       const nextSlot = nextSlots[ls.service.id]
                       const slotText = nextSlot ? new Date(nextSlot).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Accra' }) : 'No upcoming slot'
                       const depositText = ls.service.depositAmount > 0 ? `Deposit ${formatPrice(ls.service.depositAmount)} · ` : ''
                       return (
                         <div key={ls.service.id} className="flex items-center justify-between gap-3 p-3 rounded-lg border border-amber-200 bg-white/50">
                           <div className="flex-1">
                             <div className="text-sm font-semibold text-amber-900">Book {ls.label}</div>
                             <div className="text-xs text-amber-700">
                               {depositText}Price: {formatPrice(ls.service.startingPrice)} · Next slot: {slotText}
                             </div>
                           </div>
                           <Link
                             href={`/bookings/new?serviceId=${ls.service.id}&ref=product:${productId}`}
                             className="text-xs md:text-sm text-blue-600 hover:underline font-medium whitespace-nowrap"
                           >
                             Book {ls.label}
                           </Link>
                         </div>
                       )
                     })}
                   </div>
                 </div>
               )}

               <div className="mb-6">
                <p className="text-slate-600 text-sm md:text-base leading-relaxed whitespace-pre-line">
                  {showFullDescription ? product.description : descriptionPreview}
                </p>
                {product.description && product.description.length > 150 && (
                  <button
                    onClick={() => setShowFullDescription(!showFullDescription)}
                    className="text-xs md:text-sm text-[#1E40AF] font-medium mt-2 hover:underline"
                  >
                    {showFullDescription ? 'Show Less' : 'Show More'}
                  </button>
                )}
              </div>

              {product.variants && product.variants.length > 1 && (() => {
                const activeVariants = product.variants.filter((v: ProductVariant) => v.active)
                const attributeTypes = ['color', 'size', 'age'] as const
                const presentAttributes = attributeTypes.filter(attr =>
                  activeVariants.some((v: ProductVariant) => v[attr] !== null && v[attr] !== undefined && v[attr] !== '')
                )

                const getAttributeOptions = (attr: string) => {
                  const values = Array.from(new Set(activeVariants.map((v: ProductVariant) => v[attr as keyof ProductVariant] as string | null).filter(Boolean)))
                  return values as string[]
                }

                const findMatchingVariant = (): ProductVariant | null => {
                  if (presentAttributes.length === 0) return selectedVariant
                  const match = activeVariants.find((v: ProductVariant) =>
                    presentAttributes.every(attr => {
                      const val = selectedAttributes[attr]
                      return val === null || val === undefined || v[attr as keyof ProductVariant] === val
                    })
                  )
                  return match ?? null
                }

                const handleAttributeSelect = (attr: string, value: string) => {
                  setSelectedAttributes(prev => {
                    const next = { ...prev, [attr]: prev[attr] === value ? null : value }
                    const match = activeVariants.find((v: ProductVariant) =>
                      presentAttributes.every(a => {
                        const val = next[a]
                        return val === null || val === undefined || v[a as keyof ProductVariant] === val
                      })
                    )
                    if (match) setSelectedVariant(match)
                    return next
                  })
                }

                const matchingVariant = findMatchingVariant()

                return (
                  <div className="mb-6 space-y-3">
                    {presentAttributes.map(attr => {
                      const options = getAttributeOptions(attr)
                      if (options.length === 0) return null
                      const label = attr.charAt(0).toUpperCase() + attr.slice(1)
                      return (
                        <div key={attr}>
                          <label className="block text-sm font-medium text-[#0F1F3D] mb-2">{label}</label>
                          <div className="flex flex-wrap gap-2">
                            {options.map(option => {
                              const isSelected = selectedAttributes[attr] === option
                              const variantForOption = activeVariants.find((v: ProductVariant) => v[attr as keyof ProductVariant] === option)
                              const isAvailable = variantForOption ? (variantForOption.stock - (variantForOption.reservedQuantity || 0)) > 0 : true
                              return (
                                <button
                                  key={option}
                                  onClick={() => handleAttributeSelect(attr, option)}
                                  disabled={!isAvailable}
                                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-all ${
                                    isSelected
                                      ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                                      : isAvailable
                                        ? 'bg-white text-gray-700 border-gray-200 hover:border-blue-300 hover:text-blue-600'
                                        : 'bg-gray-100 text-gray-400 border-gray-200 line-through decoration-gray-400 cursor-not-allowed'
                                  }`}
                                >
                                  {attr === 'color' ? (
                                    <span className="inline-block w-3 h-3 rounded-full mr-1.5 border border-gray-200" style={{ backgroundColor: option.toLowerCase() }} />
                                  ) : null}
                                  {option}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )
              })()}

              <div className="mb-6">
                <label className="block text-sm font-medium text-[#0F1F3D] mb-2">Quantity</label>
                <div className="flex items-center rounded-xl shadow-sm overflow-hidden w-fit">
                  <button
                    onClick={() => handleQuantityChange(quantity - 1)}
                    disabled={quantity <= 1}
                    className="w-11 h-11 rounded-l-xl border border-gray-200 bg-white hover:bg-gray-50 flex items-center justify-center text-xl font-light text-navy transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <FiMinus className="w-4 h-4" />
                  </button>
                  <div className="w-14 h-11 border-t border-b border-gray-200 bg-white flex items-center justify-center text-base font-semibold text-navy">
                    {quantity}
                  </div>
                  <button
                    onClick={() => handleQuantityChange(quantity + 1)}
                    disabled={quantity >= variantStock}
                    className="w-11 h-11 rounded-r-xl border border-gray-200 bg-blue-600 hover:bg-blue-700 flex items-center justify-center text-xl font-light text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <FiPlus className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {product.store?.id ? (
                <div className="mb-4">
                  <SellerTrustStrip storeId={product.store.id} profile={trustProfile} />
                </div>
              ) : null}

              <div className="space-y-3 mb-6">
                <Button
                  ref={addToCartButtonRef}
                  onClick={addToCart}
                  disabled={addingToCart || availableStock === 0}
                  fullWidth
                  className="h-14 bg-gradient-to-r from-blue-600 to-blue-800 hover:from-blue-700 hover:to-blue-900 text-white font-semibold text-base rounded-xl flex items-center justify-center gap-3 transition-all shadow-md hover:shadow-lg"
                >
                  <FiShoppingCart className="w-5 h-5" />
                  <span>
                    {addingToCart
                      ? 'Adding...'
                      : availableStock === 0 && product.availabilityType === 'IN_STOCK'
                        ? 'Out of Stock'
                        : product.availabilityType === 'PREORDER'
                          ? 'Pre-order Now'
                          : product.availabilityType === 'BACKORDER'
                            ? 'Backorder'
                            : 'Add to Cart'}
                  </span>
                </Button>
                <Button variant="outline" size="lg" fullWidth className="h-12 md:h-14 text-base md:text-lg font-semibold">
                  Buy Now
                </Button>
              </div>

              <div className="border-t border-slate-200 pt-6">
                <div className="flex items-center gap-3">
                  {product.store?.logo ? (
                    <div className="w-12 h-12 rounded-xl overflow-hidden bg-gray-100 flex-shrink-0 border border-gray-200">
                      <Image
                        src={product.store.logo}
                        alt={product.store.name}
                        className="object-cover w-full h-full"
                        width={48}
                        height={48}
                      />
                    </div>
                  ) : (
                    <div className="w-12 h-12 rounded-xl bg-blue-100 flex items-center justify-center flex-shrink-0">
                      <span className="text-blue-700 font-bold text-lg">
                        {product.store?.name?.[0]?.toUpperCase() ?? 'S'}
                      </span>
                    </div>
                  )}
                    <div className="flex flex-col">
                      <div className="flex items-center gap-1 flex-wrap">
                        <span className="font-semibold text-gray-900 text-sm md:text-base truncate">
                          {truncateVendorName(product.store?.name ?? 'Unknown Store')}
                        </span>
                        {trustProfile?.trustTier && trustProfile?.trustTierCriteria && (
                          <TrustTierBadge
                            tier={trustProfile.trustTier}
                            criteria={trustProfile.trustTierCriteria}
                            className="ml-1"
                          />
                        )}
                        {(!trustProfile?.trustTier || trustProfile.trustTier === 'New') && (() => {
                          const badge = product.store?.badgeTier || (product.store?.isVerified ? 'TRUSTED' : null)
                          const badgeInfo = getVendorBadgeColor(product.store?.badgeTier, product.store?.isVerified ?? false)
                          if (!badgeInfo) return null
                          return (
                            <MdVerified
                              className="w-5 h-5"
                              style={{ color: badgeInfo.color }}
                              title={badgeInfo.tooltip}
                            />
                          )
                        })()}
                        <DhreamSellerBadge className="h-6 w-auto max-w-none" />
                      </div>
                      {vendorTrust && (
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Selling since {new Date(vendorTrust.memberSince).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}
                          {' · '}
                          {vendorTrust.isNewSeller
                            ? `${vendorTrust.completedOrders} completed order${vendorTrust.completedOrders !== 1 ? 's' : ''}`
                            : `${vendorTrust.completedOrders} completed orders`}
                        </p>
                      )}
                      <Link
                        href={`/vendor/${product.store?.slug ?? product.store?.id}`}
                        className="text-xs md:text-sm text-[#1E40AF] hover:underline"
                      >
                        View Store
                      </Link>
                      {product.store?.mainPhoneNumber && (() => {
                        const telLink = getTelLink(product.store.mainPhoneNumber)
                        const formattedPhone = formatGhanaPhoneNumber(product.store.mainPhoneNumber) || product.store.mainPhoneNumber
                        return (
                          <a
                            href={telLink || '#'}
                            className="inline-flex items-center gap-1.5 text-xs md:text-sm text-[#1E40AF] hover:underline mt-1"
                          >
                            <FiPhone className="w-3.5 h-3.5" />
                            <span>Call Vendor</span>
                            <span className="text-slate-600">{formattedPhone}</span>
                          </a>
                        )
                      })()}
          </div>
        </div>

        {vendorProducts.length > 0 && product.store && (
          <section className="mt-8 md:mt-12">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
              <h2 className="text-xl md:text-2xl font-bold text-deep-navy mb-4 md:mb-6">
                More from {product.store.name}
              </h2>
              <ScrollableRow>
                {vendorProducts.map((p) => (
                  <RailProductCard key={p.id} product={p} />
                ))}
              </ScrollableRow>
            </div>
          </section>
        )}

        {relatedProducts.length > 0 && (
          <section className="mt-8 md:mt-12">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
              <h2 className="text-xl md:text-2xl font-bold text-deep-navy mb-4 md:mb-6">
                You Might Also Like
              </h2>
              <ScrollableRow>
                {relatedProducts.map((p) => (
                  <RailProductCard key={p.id} product={p} />
                ))}
              </ScrollableRow>
            </div>
          </section>
        )}
      </div>
            </div>
          </div>
        </div>

        <div className="mt-8 md:mt-12">
          <div className="flex gap-4 md:gap-8 border-b border-slate-200 mb-4 md:mb-6 overflow-x-auto">
            <button
              onClick={() => setActiveTab('description')}
              className={`pb-3 px-1 text-sm md:text-base font-medium transition-colors whitespace-nowrap ${
                activeTab === 'description'
                  ? 'text-[#1E40AF] border-b-2 border-[#1E40AF]'
                  : 'text-slate-600 hover:text-[#0F1F3D]'
              }`}
            >
              Description
            </button>
            <button
              id="reviews-tab"
              onClick={() => setActiveTab('reviews')}
              className={`pb-3 px-1 text-sm md:text-base font-medium transition-colors whitespace-nowrap ${
                activeTab === 'reviews'
                  ? 'text-[#1E40AF] border-b-2 border-[#1E40AF]'
                  : 'text-slate-600 hover:text-[#0F1F3D]'
              }`}
            >
              Reviews ({product.reviewCount})
            </button>
          </div>

            <div className="min-h-[200px]">
              {activeTab === 'description' ? (
                <div className="prose prose-slate max-w-none">
                  <p className="text-slate-600 leading-relaxed text-sm md:text-base whitespace-pre-line">
                    {product.description ?? 'No description available for this product.'}
                  </p>
                </div>
              ) : (
                <div>
                  <div className="flex items-center justify-between mb-6">
                    <div>
                      <h3 className="text-xl font-bold text-deep-navy">Customer Reviews</h3>
                      {product.reviewCount > 0 && (
                        <p className="text-slate-600 mt-1">
                          {product.averageRating.toFixed(1)} out of 5 ({product.reviewCount} review{product.reviewCount !== 1 ? 's' : ''})
                        </p>
                      )}
                    </div>
                    {user && user.role === 'CUSTOMER' && canReviewProduct && !showReviewForm && (
                      <Button variant="outline" onClick={() => setShowReviewForm(true)}>
                        Write a Review
                      </Button>
                    )}
                  </div>

                  {user && user.role === 'CUSTOMER' && !canReviewProduct && !showReviewForm && eligibilityReason === 'already_reviewed' && (
                    <div className="mb-6 p-4 bg-slate-50 rounded-lg border border-slate-200">
                      <p className="text-slate-700 text-sm">
                        You have already reviewed this product. Thank you for your feedback!
                      </p>
                    </div>
                  )}

                  {user && user.role === 'CUSTOMER' && !canReviewProduct && !showReviewForm && eligibilityReason === 'not_purchased' && (
                    <div className="mb-6 p-4 bg-slate-50 rounded-lg border border-slate-200">
                      <p className="text-slate-700 text-sm">
                        Only customers who received this item can review it.
                      </p>
                    </div>
                  )}

                  {!user && (
                    <div className="mb-6 p-4 bg-slate-50 rounded-lg border border-slate-200">
                      <p className="text-slate-700 text-sm">
                        Please <Link href="/login" className="text-[#1E40AF] hover:underline">log in</Link> as a customer to review this product.
                      </p>
                    </div>
                  )}

                  {showReviewForm && (
                    <Card variant="elevated" className="mb-8">
                      <CardContent className="pt-6">
                        <h3 className="text-lg font-semibold text-deep-navy mb-4">Rate This Product</h3>
                        {reviewError && (
                          <div className="mb-4 p-3 bg-red-50 text-red-600 rounded-lg text-sm">
                            {reviewError}
                          </div>
                        )}
                        <div className="space-y-4">
                          <div>
                            <label className="block text-sm font-medium text-slate-700 mb-3">Rating</label>
                            <div className="flex gap-1">
                              {[1, 2, 3, 4, 5].map((star) => (
                                <button
                                  key={star}
                                  type="button"
                                  onClick={() => setReviewRating(star)}
                                  className={`text-2xl ${star <= reviewRating ? 'text-premium-gold' : 'text-slate-300'}`}
                                >
                                  ★
                                </button>
                              ))}
                            </div>
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-slate-700 mb-3">
                              Your Comment <span className="text-red-500">*</span>
                            </label>
                            <textarea
                              value={reviewComment}
                              onChange={(e) => setReviewComment(e.target.value)}
                              rows={4}
                              required
                              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-royal-blue/50 focus:border-royal-blue transition-all duration-200"
                              placeholder="Share your experience with this product..."
                            />
                          </div>
                          <div className="flex gap-3 pt-2">
                            <Button onClick={submitProductReview} disabled={submittingReview}>
                              {submittingReview ? 'Submitting...' : 'Submit Review'}
                            </Button>
                            <Button
                              variant="ghost"
                              onClick={() => {
                                setShowReviewForm(false)
                                setReviewRating(5)
                                setReviewComment('')
                                setReviewError(null)
                              }}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  )}

                  <div className="space-y-4">
                    {reviews.length === 0 ? (
                      <EmptyState
                        icon={
                          <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.417-4.03 8-9 8a9.863 9.863 0 01-4.255-.94L3 20l1.395-2.42C3.512 15.042 3 13.574 3 12c0-1.593.559-3.036 1.544-4.292A8.966 8.966 0 0112 4.97c4.97 0 9 3.582 9 8z" />
                          </svg>
                        }
                        title="No reviews yet"
                        description={canReviewProduct ? 'Be the first to review this product!' : 'No reviews for this product yet.'}
                      />
                    ) : (
                      reviews.map((review: ProductReview) => (
                        <div key={review.id} className="border border-slate-200 rounded-xl p-4">
                          <div className="flex items-center gap-2 mb-2">
                            <div className="flex items-center gap-1">
                              {renderStars(review.rating, 'sm')}
                            </div>
                            <span className="text-sm font-medium text-[#0F1F3D]">{review.reviewer}</span>
                            {review.isVerifiedPurchase && (
                              <Badge variant="success" size="sm">Verified</Badge>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 mb-2">
                            {new Date(review.createdAt).toLocaleDateString('en-US', {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                            })}
                          </p>
                          <p className="text-slate-600 text-sm">{review.comment}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
        </div>
      </div>

      {showFloatingCTA && (
        <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-slate-200 p-4 z-50 md:hidden shadow-2xl">
          <div className="flex items-center justify-between gap-4">
<div>
                <span className="text-xs text-slate-600">Price:</span>
                <p className="text-base font-bold text-[#0F1F3D]">
                  {formatPrice(effectivePrice)}
                </p>
              </div>
            <Button
              onClick={addToCart}
              disabled={addingToCart || availableStock === 0}
              variant="primary"
              size="md"
              className="flex-1 max-w-xs h-11"
            >
              <FiShoppingCart className="w-4 h-4 mr-1" />
              Add to Cart
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
