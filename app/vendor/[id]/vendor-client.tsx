'use client'

import Image from 'next/image'
import { getOptimizedCloudinaryUrl } from '@/lib/cloudinary-image'
import { useState, useEffect } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { Card, CardContent } from '@/components/Card'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Skeleton, SkeletonCard, SkeletonReviews } from '@/components/Skeleton'
import { formatPrice } from '@/lib/currency'
import { formatGhanaPhoneNumber, getWhatsAppLink, getTelLink, getWhatsAppLinks } from '@/lib/phone'
import { truncateVendorName } from '@/lib/utils'
import { getVendorBadgeInfo } from '@/lib/vendor-badge'
import { MIN_ORDERS_FOR_RATES, RESPONSE_WINDOW_DAYS } from '@/lib/trust/constants'
import { MdVerified } from 'react-icons/md'
import { FiShield, FiCheckCircle, FiPackage, FiXCircle, FiStar, FiCalendar, FiTruck, FiMail } from 'react-icons/fi'
import { FaCrown } from 'react-icons/fa'
import { ProductBadges, calculateProductBadges } from '@/components/ProductBadges'
import { ProductStockIndicator } from '@/components/ProductStockIndicator'
import { VendorFollowButton } from '@/components/VendorFollowButton'
import { TrustBadge } from '@/components/TrustBadges'
import DhreamSellerBadge from '@/components/DhreamSellerBadge'
import NonReturnableBadge from '@/components/NonReturnableBadge'
import { getBlurDataURL, HERO_IMAGE_SIZES, CARD_IMAGE_SIZES, CARD_IMAGE_SIZES_3COL, VENDOR_LOGO_SIZES } from '@/lib/image-utils'
import { SITE_URL } from '@/lib/site-config'

interface VendorProduct {
  id: string
  slug: string | null
  name: string
  description: string | null
  price: number
  flashSalePrice?: number | null
  salesPrice?: number | null
  dealsPrice?: number | null
  stock: number
  images: Array<{
    id: string
    url: string
    alt: string | null
  }>
  category: {
    id: string
    name: string
  }
  reviewCount: number
  availabilityType?: string
  expectedArrivalDate?: string | null
  estimatedFulfillmentDays?: number | null
  preOrderNotes?: string | null
  expectedRestockDate?: string | null
  backOrderNotes?: string | null
  isReturnable?: boolean
}

interface VendorReview {
  id: string
  rating: number
  comment: string | null
  createdAt: string
  reviewer: string
  isVerifiedPurchase: boolean
}

interface VendorData {
  id: string
  name: string
  description: string | null
  mainPhoneNumber: string | null
  alternativePhoneNumber: string | null
  whatsappNumber: string | null
  location: string
  isVerified: boolean
  isFeatured: boolean
  badgeTier: string | null
  logo: string | null
  banner: string | null
  rating: number
  totalReviews: number
  createdAt: string
  memberSince: string
  completedOrders: number
  vendorCancelledCount: number
  vendorCancellationRate: number | null
  isNewSeller: boolean
  verifiedPurchaseReviewCount: number
  category: {
    id: string
    name: string
    slug: string
  } | null
  products: VendorProduct[]
  services: Array<{
    id: string
    slug: string
    title: string
    shortDescription: string | null
    description: string | null
    startingPrice: number
    pricingType: string
    thumbnail: string | null
    category: { id: string; name: string; slug: string } | null
  }>
  productCount: number
  followerCount: number
}

interface TrustSignal {
  state: string
  counts: { numerator: number; denominator: number }
  value?: {
    percentage: number
    average: number
    onTimePercentage: number
    medianDays?: number
    count: number
  }
}

interface SellerTrustProfile {
  identity: { status: 'VERIFIED' | 'UNVERIFIED'; verifiedSince?: string }
  tenure: { daysOnPlatform: number; firstSaleAt?: string }
  orders: { completed: number; lifetimeCompleted: number }
  fulfilment: TrustSignal
  cancellation: TrustSignal
  delivery: TrustSignal
  responseRate: TrustSignal
  ratings: TrustSignal
  computedAt: string
}

interface User {
  id: string
  role: string
  email: string
}

const DEFAULT_OG_IMAGE = `${SITE_URL}/assets/images/dhreamarket.png`

export default function VendorProfilePage() {
  const params = useParams()
  const vendorId = params!.id as string

  const [vendor, setVendor] = useState<VendorData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [user, setUser] = useState<User | null>(null)
  const [vendorReviews, setVendorReviews] = useState<VendorReview[]>([])
  const [reviewsLoading, setReviewsLoading] = useState(true)
  const [vendorRating, setVendorRating] = useState(0)
  const [vendorReviewCount, setVendorReviewCount] = useState(0)
  const [canReviewVendor, setCanReviewVendor] = useState(false)
  const [eligibilityReason, setEligibilityReason] = useState<string | null>(null)
  const [showReviewForm, setShowReviewForm] = useState(false)
  const [reviewRating, setReviewRating] = useState(5)
  const [reviewComment, setReviewComment] = useState('')
  const [submittingReview, setSubmittingReview] = useState(false)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [userReview, setUserReview] = useState<VendorReview | null>(null)
  const [editingReview, setEditingReview] = useState<VendorReview | null>(null)
  const [deletingReviewId, setDeletingReviewId] = useState<string | null>(null)
  const [trust, setTrust] = useState<SellerTrustProfile | null>(null)
  const [trustLoading, setTrustLoading] = useState(true)
  const [portfolioItems, setPortfolioItems] = useState<Array<{
    id: string
    imageUrl: string
    caption: string | null
    sortOrder: number
    createdAt: string
  }>>([])
  const [portfolioLoading, setPortfolioLoading] = useState(false)
  const [activeTab, setActiveTab] = useState<'products' | 'services' | 'about' | 'reviews' | 'feed'>('products')
  const [feedPosts, setFeedPosts] = useState<Array<{
    id: string
    content: string
    imageUrl: string | null
    createdAt: string
    updatedAt: string
    author: { id: string; name: string; avatar: string | null }
    likesCount: number
    commentsCount: number
  }>>([])
  const [feedLoading, setFeedLoading] = useState(false)
  const [likedPosts, setLikedPosts] = useState<Set<string>>(new Set<string>())
  const [selectedPost, setSelectedPost] = useState<{
    id: string
    content: string
    imageUrl: string | null
    author: { id: string; name: string; avatar: string | null }
    likesCount: number
    commentsCount: number
  } | null>(null)
  const [comments, setComments] = useState<Array<{
    id: string
    message: string
    createdAt: string
    author: { id: string; name: string; avatar: string | null }
  }>>([])
  const [commentText, setCommentText] = useState('')
  const [submittingComment, setSubmittingComment] = useState(false)
  const [lightboxImage, setLightboxImage] = useState<string | null>(null)

  useEffect(() => {
    if (selectedPost) {
      fetch(`/api/vendor/feed/${selectedPost.id}/comments`)
        .then((res) => res.ok ? res.json() : Promise.resolve({ comments: [] }))
        .then((data) => setComments(data.comments || []))
        .catch(() => setComments([]))
      setCommentText('')
    }
  }, [selectedPost])

  useEffect(() => {
    if (!vendorId) return

    const fetchVendor = async () => {
      try {
        setLoading(true)
        const response = await fetch(`/api/vendors/${vendorId}`)
        if (response.ok) {
          const data = await response.json()
          setVendor(data.vendor)
        } else {
          const errorData = await response.json()
          setError(errorData.error || 'Failed to load vendor profile')
        }
      } catch (err) {
        setError('Failed to load vendor profile')
        console.error(err)
      } finally {
        setLoading(false)
      }
    }

    fetchVendor()
  }, [vendorId])

  useEffect(() => {
    if (!vendorId) return

    const fetchTrust = async () => {
      setTrustLoading(true)
      try {
        const response = await fetch(`/api/trust/sellers/${vendorId}`)
        if (response.ok) {
          const data = await response.json()
          setTrust(data as SellerTrustProfile)
        } else {
          setTrust(null)
        }
      } catch (err) {
        console.error('Failed to fetch seller trust profile:', err)
        setTrust(null)
      } finally {
        setTrustLoading(false)
      }
    }

    fetchTrust()
  }, [vendorId])

  useEffect(() => {
    if (!vendorId) return
    const fetchPortfolio = async () => {
      setPortfolioLoading(true)
      try {
        const res = await fetch(`/api/provider-portfolio?storeId=${vendorId}`)
        if (res.ok) {
          const data = await res.json()
          setPortfolioItems((data.items || []).slice(0, 24))
        } else {
          setPortfolioItems([])
        }
      } catch {
        setPortfolioItems([])
      } finally {
        setPortfolioLoading(false)
      }
    }
    fetchPortfolio()
  }, [vendorId])

  useEffect(() => {
    if (vendorId && vendor) {
      fetch('/api/recently-viewed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityType: 'VENDOR', entityId: vendor.id }),
      }).catch(() => {})
    }
  }, [vendorId, vendor])

  useEffect(() => {
    if (activeTab === 'feed' && vendorId) {
      fetchFeed()
    }
  }, [activeTab, vendorId])

  useEffect(() => {
    if (vendorId) {
      fetchUser()
      fetchVendorReviews()
    }
  }, [vendorId])

  useEffect(() => {
    if (user && user.role === 'CUSTOMER' && vendorId) {
      checkCanReviewVendor()
    } else {
      setCanReviewVendor(false)
      setEligibilityReason(null)
    }
  }, [user, vendorId])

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

  const fetchVendorReviews = async () => {
    if (!vendorId) return
    try {
      setReviewsLoading(true)
      const response = await fetch(`/api/vendors/${vendorId}/reviews`)
      if (response.ok) {
        const data = await response.json()
        setVendorReviews(data.reviews || [])
        setVendorRating(data.averageRating || 0)
        setVendorReviewCount(data.totalReviews || 0)
      }
    } catch (err) {
      console.error(err)
    } finally {
      setReviewsLoading(false)
    }
  }

  const checkCanReviewVendor = async () => {
    if (!vendorId) return
    try {
      const response = await fetch(`/api/vendors/${vendorId}/reviews?checkEligibility=true`)
      if (response.ok) {
        const data = await response.json()
        setCanReviewVendor(data.canReview || false)
        setEligibilityReason(data.reason || null)
        if (data.userReview) {
          setUserReview(data.userReview)
        }
      }
    } catch (err) {
      console.error(err)
    }
  }

  const fetchFeed = async () => {
    if (!vendorId) return
    try {
      setFeedLoading(true)
      const response = await fetch(`/api/vendors/${vendorId}/feed?limit=20`)
        if (response.ok) {
          const data = await response.json()
          setFeedPosts(data.posts || [])
        }
    } catch (err) {
      console.error(err)
    } finally {
      setFeedLoading(false)
    }
  }

  const toggleLike = async (postId: string) => {
    if (!user) return
    try {
      const response = await fetch(`/api/vendor/feed/${postId}/like`, { method: 'POST' })
      if (response.ok) {
        const data = await response.json()
        setLikedPosts((prev) => {
          const next = new Set(prev)
          if (data.liked) {
            next.add(postId)
          } else {
            next.delete(postId)
          }
          return next
        })
        setFeedPosts((prev) =>
          prev.map((post) =>
            post.id === postId
              ? {
                  ...post,
                  likesCount: post.likesCount + (data.liked ? 1 : -1),
                }
              : post
          )
        )
      }
    } catch (err) {
      console.error(err)
    }
  }

  const submitComment = async () => {
    if (!selectedPost || !commentText.trim() || !user) return
    try {
      setSubmittingComment(true)
      const response = await fetch(`/api/vendor/feed/${selectedPost.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: commentText.trim() }),
      })
      if (response.ok) {
        const data = await response.json()
        setComments((prev) => [...prev, data.comment])
        setCommentText('')
        setFeedPosts((prev) =>
          prev.map((post) =>
            post.id === selectedPost.id
              ? { ...post, commentsCount: post.commentsCount + 1 }
              : post
          )
        )
        setSelectedPost((prev) =>
          prev ? { ...prev, commentsCount: prev.commentsCount + 1 } : prev
        )
      }
    } catch (err) {
      console.error(err)
    } finally {
      setSubmittingComment(false)
    }
  }

  const renderStars = (rating: number, interactive: boolean = false, onSelect?: (rating: number) => void) => {
    return (
      <div className="flex gap-1">
        {[1, 2, 3, 4, 5].map((star) => (
          <button
            key={star}
            type="button"
            disabled={!interactive}
            onClick={() => onSelect && onSelect(star)}
            className={`text-lg ${
              star <= rating ? 'text-premium-gold' : 'text-slate-300'
            } ${interactive ? 'hover:text-premium-gold cursor-pointer' : ''}`}
          >
            ★
          </button>
        ))}
      </div>
    )
  }

  const getCustomerInitials = (name: string) => {
    return name.charAt(0).toUpperCase()
  }

  const submitVendorReview = async () => {
    if (!vendorId || !reviewComment.trim()) return
    try {
      setSubmittingReview(true)
      setReviewError(null)
      const response = await fetch(`/api/vendors/${vendorId}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating: reviewRating, comment: reviewComment.trim() }),
      })
      if (response.ok) {
        setReviewComment('')
        setReviewRating(5)
        setShowReviewForm(false)
        fetchVendorReviews()
        checkCanReviewVendor()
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

  const updateVendorReview = async () => {
    if (!vendorId || !editingReview || !reviewComment.trim()) return
    try {
      setSubmittingReview(true)
      setReviewError(null)
      const response = await fetch(`/api/vendors/${vendorId}/reviews/${editingReview.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating: reviewRating, comment: reviewComment.trim() }),
      })
      if (response.ok) {
        setReviewComment('')
        setReviewRating(5)
        setEditingReview(null)
        setShowReviewForm(false)
        fetchVendorReviews()
        checkCanReviewVendor()
      } else {
        const errorData = await response.json()
        setReviewError(errorData.error || 'Failed to update review')
      }
    } catch (err) {
      setReviewError('Failed to update review')
      console.error(err)
    } finally {
      setSubmittingReview(false)
    }
  }

  const deleteVendorReview = async (reviewId: string) => {
    if (!vendorId) return
    if (!confirm('Are you sure you want to delete this review?')) return
    try {
      setDeletingReviewId(reviewId)
      const response = await fetch(`/api/vendors/${vendorId}/reviews/${reviewId}`, {
        method: 'DELETE',
      })
      if (response.ok) {
        fetchVendorReviews()
        checkCanReviewVendor()
      }
    } catch (err) {
      console.error(err)
    } finally {
      setDeletingReviewId(null)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="w-full h-64 bg-slate-200 rounded-lg mb-8 animate-pulse" />
          <div className="bg-white rounded-lg shadow-sm p-8 mb-8 -mt-20 relative z-10 animate-pulse">
            <div className="flex flex-col md:flex-row items-center md:items-end gap-6">
              <div className="w-32 h-32 rounded-full bg-slate-200" />
              <div className="flex-1 space-y-4">
                <div className="h-8 bg-slate-200 rounded w-1/3" />
                <div className="h-5 bg-slate-200 rounded w-1/4" />
                <div className="h-4 bg-slate-200 rounded w-1/2" />
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[...Array(12)].map((_, i) => (
              <SkeletonCard key={i} />
            ))}
          </div>
        </div>
      </div>
    )
  }

  if (error || !vendor) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-8">
        <EmptyState
          icon={
            <svg className="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
            </svg>
          }
          title="Vendor Not Found"
          description={error || "The vendor you're looking for doesn't exist or hasn't completed their profile yet."}
          actionLabel="Back to Marketplace"
          onAction={() => window.location.href = '/marketplace'}
        />
      </div>
    )
  }

  const formatTimeOnPlatform = (days: number): string => {
    const years = Math.floor(days / 365)
    if (years > 0) return `${years} year${years === 1 ? '' : 's'} on platform`
    const months = Math.floor(days / 30)
    if (months > 0) return `${months} month${months === 1 ? '' : 's'} on platform`
    return `${days} day${days === 1 ? '' : 's'} on platform`
  }

  const isVerified = trust ? trust.identity.status === 'VERIFIED' : Boolean(vendor.isVerified)
  const completedOrders = trust ? trust.orders.completed : (vendor?.completedOrders ?? 0)
  const isNewSeller = trust
    ? trust.fulfilment.state === 'INSUFFICIENT_DATA'
    : vendor?.isNewSeller ?? completedOrders < MIN_ORDERS_FOR_RATES
  const fulfilmentRate =
    trust?.fulfilment.state === 'OK' && trust.fulfilment.value
      ? `${trust.fulfilment.value.percentage}%`
      : '—'
  const cancellationRate =
    trust?.cancellation.state === 'OK' && trust.cancellation.value
      ? `${trust.cancellation.value.percentage}%`
      : '—'
  const deliveryReliability =
    trust?.delivery.state === 'OK' && trust.delivery.value
      ? `${trust.delivery.value.onTimePercentage}% on-time${trust.delivery.value.medianDays != null ? ', ' + trust.delivery.value.medianDays.toFixed(1) + ' days median' : ''}`
      : '—'
  const responseRateLabel = `Replies within ${RESPONSE_WINDOW_DAYS} days of payment`
  const responseRate =
    trust?.responseRate.state === 'OK' && trust.responseRate.value
      ? `${trust.responseRate.value.percentage}%`
      : '—'
  const timeOnPlatform = trust
    ? formatTimeOnPlatform(trust.tenure.daysOnPlatform)
    : vendor?.memberSince
      ? `Selling since ${new Date(vendor.memberSince).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}`
      : '—'
  const ratingAverage = trust?.ratings.state === 'OK' && trust.ratings.value ? trust.ratings.value.average : null
  const ratingCount = trust?.ratings.state === 'OK' && trust.ratings.value ? trust.ratings.value.count : 0

  return (
    <div className="min-h-screen bg-slate-50">
      {vendor.banner && (
        <div className="relative h-64 md:h-80 overflow-hidden">
          <Image
            src={vendor.banner}
            alt={`${vendor.name} banner`}
            className="w-full h-full object-cover"
            fill
            priority
            sizes={HERO_IMAGE_SIZES}
            placeholder="blur"
            blurDataURL={getBlurDataURL()}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent" />
        </div>
      )}

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className={`bg-white rounded-lg shadow-sm p-8 mb-8 ${vendor.banner ? '-mt-20 relative z-10' : ''}`}>
          <div className="flex flex-col md:flex-row items-center md:items-end gap-6">
            <div className="relative w-32 h-32 rounded-full overflow-hidden bg-slate-100 flex items-center justify-center border-4 border-white shadow-lg">
              {vendor.logo ? (
                <Image src={getOptimizedCloudinaryUrl(vendor.logo, 80)} alt={vendor.name} className="object-cover w-full h-full" fill sizes={VENDOR_LOGO_SIZES} placeholder="blur" blurDataURL={getBlurDataURL()}  unoptimized />
              ) : (
                <span className="text-4xl font-bold text-slate-700">
                  {vendor.name.charAt(0).toUpperCase()}
                </span>
              )}
            </div>

            <div className="flex-1 text-center md:text-left">
              <div className="mb-2">
                <DhreamSellerBadge className="h-10 w-auto max-w-none" />
              </div>
              <div className="flex flex-wrap items-center justify-center md:justify-start gap-2 mb-2">
                <h1 className="text-3xl font-bold text-deep-navy">{truncateVendorName(vendor.name)}</h1>
                {(() => {
                  const badgeInfo = getVendorBadgeInfo(vendor.badgeTier as any)
                  if (badgeInfo && vendor.isVerified) {
                    const iconColor = badgeInfo.tier === 'PLATINUM' ? 'text-slate-700' : badgeInfo.tier === 'PREMIUM' ? 'text-premium-gold' : 'text-sky-500'
                    return (
                      <>
                        <Badge variant={badgeInfo.variant} size="md">
                          {badgeInfo.displayLabel}
                        </Badge>
                        <MdVerified className={`w-4 h-4 flex-shrink-0 ${iconColor}`} />
                      </>
                    )
                  }
                  if (vendor.isVerified) {
                    return (
                      <MdVerified className="w-4 h-4 text-sky-500 flex-shrink-0 inline-block" />
                    )
                  }
                  return null
                })()}
                {vendor.isFeatured && (
                  <Badge variant="premium" size="md">
                    <svg className="w-4 h-4 mr-1" fill="currentColor" viewBox="0 0 20 20">
                      <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                    </svg>
                    Featured
                  </Badge>
                )}
              </div>

              {vendor.category && (
                <p className="text-slate-600 mb-2">
                  <Link href={`/marketplace?vendorCategory=${vendor.category.id}`} className="hover:text-royal-blue transition-colors">
                    {vendor.category.name}
                  </Link>
                </p>
              )}

              <div className="flex items-center justify-center md:justify-start gap-4 text-sm text-slate-500 mb-4">
                <div className="flex items-center gap-1">
                  <svg className="w-5 h-5 text-premium-gold" fill="currentColor" viewBox="0 0 20 20">
                    <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                  </svg>
                  <span className="font-medium">{vendor.rating.toFixed(1)}</span>
                  <span>({vendor.totalReviews} reviews)</span>
                </div>
                <div className="flex items-center gap-1">
                  <svg className="w-5 h-5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                  </svg>
                  <span>{vendor.productCount} products</span>
                </div>
              </div>

              {vendor.description && (
                <p className="text-slate-600 max-w-2xl mb-6">{vendor.description}</p>
              )}

              {(vendor.mainPhoneNumber || vendor.alternativePhoneNumber || vendor.whatsappNumber || vendor.location) && (
                <div className="mb-6 p-4 bg-slate-50 rounded-lg">
                  <h3 className="text-sm font-semibold text-slate-700 mb-3 flex items-center">
                    <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314-11.314l1.414 1.414" />
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                    </svg>
                    Store Information
                  </h3>
                  <div className="space-y-2">
                    {vendor.location && (
                      <div className="flex items-center justify-between py-2 border-b border-slate-200 last:border-0">
                        <span className="text-sm text-slate-600">📍 Location:</span>
                        <span className="text-sm font-medium text-slate-900">
                          {vendor.location}
                        </span>
                      </div>
                    )}
                    {vendor.mainPhoneNumber && (
                      <div className="flex items-center justify-between py-2 border-b border-slate-200 last:border-0">
                        <span className="text-sm text-slate-600">📞 Main Call:</span>
                        <a
                          href={getTelLink(vendor.mainPhoneNumber) || '#'}
                          className="text-sm font-medium text-royal-blue hover:text-purple-600 transition-colors"
                        >
                          {formatGhanaPhoneNumber(vendor.mainPhoneNumber) || vendor.mainPhoneNumber}
                        </a>
                      </div>
                    )}
                    {vendor.alternativePhoneNumber && (
                      <div className="flex items-center justify-between py-2 border-b border-slate-200 last:border-0">
                        <span className="text-sm text-slate-600">📞 Alternative:</span>
                        <a
                          href={getTelLink(vendor.alternativePhoneNumber) || '#'}
                          className="text-sm font-medium text-royal-blue hover:text-purple-600 transition-colors"
                        >
                          {formatGhanaPhoneNumber(vendor.alternativePhoneNumber) || vendor.alternativePhoneNumber}
                        </a>
                      </div>
                    )}
                    {vendor.whatsappNumber && (
                      <div className="flex items-center justify-between py-2">
                        <span className="text-sm text-slate-600">💬 WhatsApp:</span>
                        <a
                          href={getWhatsAppLink(vendor.whatsappNumber) || '#'}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-sm font-medium text-green-600 hover:text-green-700 transition-colors flex items-center gap-1"
                        >
                          {formatGhanaPhoneNumber(vendor.whatsappNumber) || vendor.whatsappNumber}
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
                            <path d="M12.04 2.01A9.99 9.99 0 002.03 11.91c0 1.7.43 3.33 1.18 4.76L2 22l5.34-1.32a9.93 9.93 0 004.6-1.22 9.99 9.99 0 008.9-8.9c0-2.73-1.08-5.24-2.83-7.03A9.96 9.96 0 0012.04 2.01z" />
                          </svg>
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-3">
                {vendor.whatsappNumber && getWhatsAppLinks(vendor.whatsappNumber).map((link, index) => (
                  <a
                    key={index}
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-xl bg-green-500 hover:bg-green-600 text-white px-4 py-2 text-sm font-medium transition-colors"
                  >
                    <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                      <path d="M12.04 2.01A9.99 9.99 0 002.03 11.91c0 1.7.43 3.33 1.18 4.76L2 22l5.34-1.32a9.93 9.93 0 004.6-1.22 9.99 9.99 0 008.9-8.9c0-2.73-1.08-5.24-2.83-7.03A9.96 9.96 0 0012.04 2.01z" />
                    </svg>
                    Chat on WhatsApp{getWhatsAppLinks(vendor.whatsappNumber).length > 1 ? ` ${index + 1}` : ''}
                  </a>
                ))}
                <VendorFollowButton vendorId={vendor.id} initialFollowerCount={vendor.followerCount} />
                <Link href={`/marketplace?vendorCategory=${vendor.category?.id || ''}`}>
                  <Button variant="outline" size="lg">
                    View All Products
                  </Button>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mb-8">
        <div className="rounded-3xl bg-white border border-slate-100 shadow-[0_8px_30px_rgb(0,0,0,0.04)] overflow-hidden">
          <div className="relative bg-gradient-to-r from-blue-600 to-indigo-700 px-6 py-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15">
                  <FiShield className="h-5 w-5 text-white" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-white">Trust & Verification</h3>
                  <p className="text-xs text-blue-100">Checked by Dhream Market</p>
                </div>
              </div>
              {vendor.isVerified && vendor.badgeTier && (
                <div className="hidden sm:flex items-center gap-1.5 rounded-full bg-gradient-to-r from-amber-300 to-yellow-500 px-3 py-1">
                  <FaCrown className="h-3.5 w-3.5 text-amber-700" />
                  <span className="text-xs font-semibold text-amber-700">{vendor.badgeTier}</span>
                </div>
              )}
            </div>
          </div>

          <div className="px-6 py-4">
            <div className={`inline-flex w-full items-center justify-center gap-2 rounded-full px-4 py-2 ${
              isVerified ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
            }`}>
              <FiCheckCircle className={`h-4 w-4 ${isVerified ? 'text-emerald-500' : 'text-slate-400'}`} />
              <span className="text-sm font-medium">
                {isVerified ? 'Identity verified' : 'Identity not verified'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 px-6 pb-6">
            <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
              <div className="flex items-center gap-2 mb-2">
                <div className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-100 text-blue-600">
                  <FiPackage className="h-3.5 w-3.5" />
                </div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Completed Orders</span>
              </div>
              <p className="text-xl font-bold text-slate-900">{completedOrders}</p>
              {isNewSeller && <p className="text-xs text-slate-500">New seller</p>}
            </div>

            <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
              <div className="flex items-center gap-2 mb-2">
                <div className="flex h-6 w-6 items-center justify-center rounded-md bg-emerald-100 text-emerald-600">
                  <FiCheckCircle className="h-3.5 w-3.5" />
                </div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Fulfilment Rate</span>
              </div>
              <p className="text-xl font-bold text-slate-900">{fulfilmentRate}</p>
            </div>

            <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
              <div className="flex items-center gap-2 mb-2">
                <div className="flex h-6 w-6 items-center justify-center rounded-md bg-rose-100 text-rose-600">
                  <FiXCircle className="h-3.5 w-3.5" />
                </div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Cancellation Rate</span>
              </div>
              <p className="text-xl font-bold text-slate-900">{cancellationRate}</p>
            </div>

            <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
              <div className="flex items-center gap-2 mb-2">
                <div className="flex h-6 w-6 items-center justify-center rounded-md bg-amber-100 text-amber-600">
                  <FiTruck className="h-3.5 w-3.5" />
                </div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Delivery Reliability</span>
              </div>
              <p className="text-xl font-bold text-slate-900">{deliveryReliability}</p>
            </div>

            <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
              <div className="flex items-center gap-2 mb-2">
                <div className="flex h-6 w-6 items-center justify-center rounded-md bg-purple-100 text-purple-600">
                  <FiMail className="h-3.5 w-3.5" />
                </div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Response Rate</span>
              </div>
              <p className="text-xl font-bold text-slate-900">{responseRate}</p>
              <p className="text-xs text-slate-500">{responseRateLabel}</p>
            </div>

            <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
              <div className="flex items-center gap-2 mb-2">
                <div className="flex h-6 w-6 items-center justify-center rounded-md bg-indigo-100 text-indigo-600">
                  <FiCalendar className="h-3.5 w-3.5" />
                </div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Time on Platform</span>
              </div>
              <p className="text-xl font-bold text-slate-900">{timeOnPlatform}</p>
            </div>

            <div className="col-span-2 rounded-2xl border border-slate-100 bg-slate-50 p-4">
              <div className="flex items-center gap-2 mb-2">
                <div className="flex h-6 w-6 items-center justify-center rounded-md bg-amber-100 text-amber-600">
                  <FiStar className="h-3.5 w-3.5" />
                </div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Rating</span>
              </div>
              <p className="text-xl font-bold text-slate-900">
                {ratingAverage !== null ? `${ratingAverage.toFixed(1)} / 5` : '—'}
              </p>
              <p className="text-xs text-slate-500">
                {ratingCount > 0
                  ? `${ratingCount} verified purchase review${ratingCount !== 1 ? 's' : ''}`
                  : 'No verified reviews yet'}
              </p>
            </div>
          </div>
        </div>
      </div>

      {portfolioItems.length > 0 && (
        <section className="py-12 border-t border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-bold text-deep-navy">Provider Portfolio</h2>
              {portfolioLoading && <span className="text-sm text-slate-500">Loading…</span>}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
              {portfolioItems.map((item) => (
                <div key={item.id} className="relative aspect-square bg-slate-100 rounded-xl overflow-hidden group">
                  <img
                    src={getOptimizedCloudinaryUrl(item.imageUrl, 400)}
                    alt={item.caption || 'Portfolio item'}
                    className="object-cover w-full h-full group-hover:scale-105 transition-transform duration-200"
                    loading="lazy"
                    decoding="async"
                  />
                  {item.caption && (
                    <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent p-3">
                      <p className="text-sm text-white line-clamp-2">{item.caption}</p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mb-8">
        <div className="bg-white rounded-lg shadow-sm p-2 flex gap-1 overflow-x-auto scrollbar-hide flex-nowrap">
          {[
            { key: 'products' as const, label: 'Products' },
            { key: 'services' as const, label: 'Services' },
            { key: 'feed' as const, label: 'Feed' },
            { key: 'about' as const, label: 'About' },
            { key: 'reviews' as const, label: `Reviews${vendorReviewCount > 0 ? ` (${vendorReviewCount})` : ''}` },
          ].map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`flex-shrink-0 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                activeTab === tab.key
                  ? 'bg-royal-blue text-white'
                  : 'text-slate-600 hover:text-royal-blue hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {activeTab === 'products' && (
          <section className="py-12">
            <div className="flex items-center justify-between mb-8">
              <h2 className="text-2xl font-bold text-deep-navy">
                Products from {vendor.name}
              </h2>
              <span className="text-sm text-slate-500">
                {vendor.products.length} products
              </span>
            </div>

            {vendor.products.length === 0 ? (
              <Card variant="elevated" className="p-12">
                <EmptyState
                  icon={
                    <svg className="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                    </svg>
                  }
                  title="No products yet"
                  description="This vendor hasn't added any products yet. Check back soon!"
                />
              </Card>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {vendor.products.map((product) => {
                  const effectivePrice = product.dealsPrice ?? product.salesPrice ?? product.flashSalePrice ?? product.price
                  const badgeData = calculateProductBadges({
                    price: product.price,
                    flashSalePrice: product.flashSalePrice,
                    salesPrice: product.salesPrice,
                    dealsPrice: product.dealsPrice,
                    stock: product.stock,
                    availabilityType: product.availabilityType,
                    expectedArrivalDate: product.expectedArrivalDate,
                    expectedRestockDate: product.expectedRestockDate,
                  })
                  return (
                    <Card
                      key={product.id}
                      variant="elevated"
                      className="group flex flex-col overflow-hidden h-full p-0"
                    >
                      <Link href={`/marketplace/product/${product.slug ?? product.id}`} className="block">
                        <div className="relative aspect-[4/3] bg-slate-100 overflow-hidden w-full">
                          {product.images?.length > 0 ? (
                            <Image
                              src={getOptimizedCloudinaryUrl(product.images[0].url, 400)}
                              alt={product.images[0].alt || product.name}
                              className="object-cover"
                              fill
                              sizes={CARD_IMAGE_SIZES}
                              placeholder="blur"
                              blurDataURL={getBlurDataURL()}
                             unoptimized />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center bg-slate-100">
                              <svg className="w-8 h-8 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                              </svg>
                            </div>
                          )}
                          <ProductBadges product={badgeData} />
                        </div>
                      </Link>
                      <div className="p-2 space-y-1 flex-1 flex flex-col">
                        <Link href={`/marketplace/product/${product.slug ?? product.id}`} className="block">
                          <h3 className="text-xs font-semibold text-deep-navy line-clamp-2 group-hover:text-royal-blue transition-colors leading-tight">
                            {product.name}
                          </h3>
                        </Link>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] font-bold text-royal-blue">
                            {formatPrice(effectivePrice)}
                          </span>
                          {(badgeData.discountPercentage ?? 0) > 0 && (
                            <span className="text-[10px] text-slate-400 line-through">
                              {formatPrice(product.price)}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 min-w-0">
                          <p className="text-[10px] text-slate-500 truncate">
                            {vendor.name}
                          </p>
                          {(() => {
                            const badgeInfo = getVendorBadgeInfo(vendor.badgeTier as any)
                            if (badgeInfo) {
                              const iconColor = badgeInfo.tier === 'PLATINUM' ? 'text-slate-700' : badgeInfo.tier === 'PREMIUM' ? 'text-premium-gold' : 'text-sky-500'
                              return (
                                <MdVerified className={`w-3 h-3 flex-shrink-0 inline-block ${iconColor}`} />
                              )
                            }
                            if (vendor.isVerified) {
                              return (
                                <MdVerified className="w-3 h-3 text-sky-500 flex-shrink-0 inline-block" />
                              )
                            }
                            return null
                          })()}
                        </div>
                        <ProductStockIndicator stock={product.stock} availabilityType={product.availabilityType} />
                        <NonReturnableBadge isReturnable={product.isReturnable} />
                      </div>
                    </Card>
                  )
                })}
              </div>
            )}
          </section>
        )}

        {activeTab === 'about' && (
          <section className="py-12 border-t border-slate-200">
            {vendor.description && (
              <Card variant="elevated" className="p-8 mb-6">
                <h2 className="text-xl font-bold text-deep-navy mb-4">About {vendor.name}</h2>
                <p className="text-slate-600 whitespace-pre-wrap leading-relaxed">{vendor.description}</p>
              </Card>
            )}
            {(vendor.mainPhoneNumber || vendor.alternativePhoneNumber || vendor.whatsappNumber || vendor.location) && (
              <Card variant="elevated" className="p-8">
                <h2 className="text-xl font-bold text-deep-navy mb-6 flex items-center">
                  <svg className="w-5 h-5 mr-2 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                  </svg>
                  Store Information
                </h2>
                <div className="space-y-3">
                  {vendor.location && (
                    <div className="flex items-center justify-between py-3 border-b border-slate-100 last:border-0">
                      <span className="text-sm text-slate-600 flex items-center gap-2">
                        <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314-11.314l1.414 1.414" />
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                        </svg>
                        Location
                      </span>
                      <span className="text-sm font-medium text-slate-900">{vendor.location}</span>
                    </div>
                  )}
                  {vendor.mainPhoneNumber && (
                    <div className="flex items-center justify-between py-3 border-b border-slate-100 last:border-0">
                      <span className="text-sm text-slate-600 flex items-center gap-2">
                        <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                        </svg>
                        Main Call
                      </span>
                      <a href={getTelLink(vendor.mainPhoneNumber) || '#'} className="text-sm font-medium text-royal-blue hover:text-purple-600 transition-colors">
                        {formatGhanaPhoneNumber(vendor.mainPhoneNumber) || vendor.mainPhoneNumber}
                      </a>
                    </div>
                  )}
                  {vendor.alternativePhoneNumber && (
                    <div className="flex items-center justify-between py-3 border-b border-slate-100 last:border-0">
                      <span className="text-sm text-slate-600 flex items-center gap-2">
                        <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                        </svg>
                        Alternative
                      </span>
                      <a href={getTelLink(vendor.alternativePhoneNumber) || '#'} className="text-sm font-medium text-royal-blue hover:text-purple-600 transition-colors">
                        {formatGhanaPhoneNumber(vendor.alternativePhoneNumber) || vendor.alternativePhoneNumber}
                      </a>
                    </div>
                  )}
                  {vendor.whatsappNumber && (
                    <div className="flex items-center justify-between py-3 border-b border-slate-100 last:border-0">
                      <span className="text-sm text-slate-600 flex items-center gap-2">
                        <svg className="w-4 h-4 text-slate-400" fill="currentColor" viewBox="0 0 24 24">
                          <path d="M12.04 2.01A9.99 9.99 0 002.03 11.91c0 1.7.43 3.33 1.18 4.76L2 22l5.34-1.32a9.93 9.93 0 004.6-1.22 9.99 9.99 0 008.9-8.9c0-2.73-1.08-5.24-2.83-7.03A9.96 9.96 0 0012.04 2.01z" />
                        </svg>
                        WhatsApp
                      </span>
                      <a href={getWhatsAppLink(vendor.whatsappNumber) || '#'} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-green-600 hover:text-green-700 transition-colors">
                        {formatGhanaPhoneNumber(vendor.whatsappNumber) || vendor.whatsappNumber}
                      </a>
                    </div>
                  )}
                </div>
              </Card>
            )}
          </section>
        )}

        {activeTab === 'services' && (
          <section className="py-12 border-t border-slate-200">
            <div className="flex items-center justify-between mb-8">
              <h2 className="text-2xl font-bold text-deep-navy">
                Services from {vendor.name}
              </h2>
              <span className="text-sm text-slate-500">
                {vendor.services?.length ?? 0} services
              </span>
            </div>

            {(vendor.services?.length ?? 0) === 0 ? (
              <Card variant="elevated" className="p-12">
                <EmptyState
                  icon={
                    <svg className="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-3.582 9 8z" />
                    </svg>
                  }
                  title="No services yet"
                  description="This vendor hasn't added any services yet. Check back soon!"
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {vendor.services.map((service: any) => (
                  <Card key={service.id} variant="elevated" className="group flex flex-col overflow-hidden h-full">
                    <Link href={`/services/${service.slug}`} className="block">
                      <div className="relative aspect-[4/3] bg-slate-100 overflow-hidden w-full">
                        {service.thumbnail ? (
                          <Image
                            src={getOptimizedCloudinaryUrl(service.thumbnail, 400)}
                            alt={service.title}
                            className="object-cover"
                            fill
                            sizes={CARD_IMAGE_SIZES_3COL}
                            placeholder="blur"
                            blurDataURL={getBlurDataURL()}
                           unoptimized />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center bg-slate-100">
                            <svg className="w-8 h-8 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-3.582 9 8z" />
                            </svg>
                          </div>
                        )}
                      </div>
                    </Link>
                    <div className="p-3 flex flex-col flex-1">
                      <Link href={`/services/${service.slug}`} className="block">
                        <h3 className="text-sm font-semibold text-deep-navy line-clamp-2 group-hover:text-royal-blue transition-colors leading-tight mb-1">
                          {service.title}
                        </h3>
                      </Link>
                      <p className="text-xs text-slate-500 mb-2 line-clamp-2">
                        {service.shortDescription || service.description || 'No description'}
                      </p>
                      <div className="flex items-center justify-between mt-auto pt-1">
                        <span className="text-sm font-bold text-royal-blue">
                          {formatPrice(Number(service.startingPrice))}
                        </span>
                        <Link href={`/services/${service.slug}`} className="w-full">
                          <Button variant="outline" size="sm" className="w-full h-7 text-[11px] px-2 py-1 rounded-lg">
                            View Details
                          </Button>
                        </Link>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === 'reviews' && (
          <section className="py-12 border-t border-slate-200">
            <div className="flex items-center justify-between mb-8">
              <div>
                <h2 className="text-2xl font-bold text-deep-navy">Store Reviews</h2>
                {vendorReviewCount > 0 && (
                  <p className="text-slate-600 mt-1">
                    {vendorRating.toFixed(1)} out of 5 ({vendorReviewCount} review{vendorReviewCount !== 1 ? 's' : ''})
                  </p>
                )}
              </div>
              {user && user.role === 'CUSTOMER' && canReviewVendor && !showReviewForm && (
                <Button variant="outline" onClick={() => setShowReviewForm(true)}>
                  Write a Review
                </Button>
              )}
            </div>

            {user && user.role === 'CUSTOMER' && !canReviewVendor && !showReviewForm && eligibilityReason === 'already_reviewed' && (
              <div className="mb-6 p-4 bg-slate-50 rounded-lg border border-slate-200">
                <p className="text-slate-700 text-sm">
                  You have already reviewed this store. Thank you for your feedback!
                </p>
              </div>
            )}

            {user && user.role === 'CUSTOMER' && !canReviewVendor && !showReviewForm && eligibilityReason === 'not_purchased' && (
              <div className="mb-6 p-4 bg-slate-50 rounded-lg border border-slate-200">
                <p className="text-slate-700 text-sm">
                  Only customers who received items from this store can review it.
                </p>
              </div>
            )}

            {!user && (
              <div className="mb-6 p-4 bg-slate-50 rounded-lg border border-slate-200">
                <p className="text-slate-700 text-sm">
                  Please <Link href="/login" className="text-royal-blue hover:underline">log in</Link> as a customer to review this store.
                </p>
              </div>
            )}

            {showReviewForm && (
              <Card variant="elevated" className="mb-8">
                <CardContent className="pt-6">
                  <h3 className="text-lg font-semibold text-deep-navy mb-4">
                    {editingReview ? 'Edit Your Review' : 'Rate This Store'}
                  </h3>
                  {reviewError && (
                    <div className="mb-4 p-3 bg-red-50 text-red-600 rounded-lg text-sm">
                      {reviewError}
                    </div>
                  )}
                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-3">Rating</label>
                      {renderStars(reviewRating, true, (r) => setReviewRating(r))}
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-3">
                        Your Comment <span className="text-red-500">*</span>
                      </label>
                      <textarea
                        value={reviewComment}
                        onChange={(e) => setReviewComment(e.target.value)}
                        rows={4}
                        className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-royal-blue/50 focus:border-royal-blue transition-all duration-200"
                        placeholder="Share your experience with this store..."
                      />
                    </div>
                    <div className="flex gap-3 pt-2">
                      <Button onClick={editingReview ? updateVendorReview : submitVendorReview} disabled={submittingReview}>
                        {submittingReview ? (editingReview ? 'Updating...' : 'Submitting...') : (editingReview ? 'Update Review' : 'Submit Review')}
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setShowReviewForm(false)
                          setReviewRating(5)
                          setReviewComment('')
                          setEditingReview(null)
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

            {reviewsLoading ? (
              <SkeletonReviews count={3} />
            ) : vendorReviews.length === 0 ? (
              <EmptyState
                icon={
                  <svg className="w-12 h-12 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                  </svg>
                }
                title="No reviews yet"
                description={canReviewVendor ? 'Be the first to review this store!' : 'No reviews for this store yet.'}
              />
            ) : (
              <div className="space-y-4">
                {vendorReviews.map((review) => (
                  <Card key={review.id} variant="elevated">
                    <CardContent className="pt-6">
                      <div className="flex items-start justify-between mb-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-full bg-royal-blue/10 flex items-center justify-center text-royal-blue font-semibold">
                            {getCustomerInitials(review.reviewer)}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <p className="font-medium text-deep-navy">{review.reviewer}</p>
                              {review.isVerifiedPurchase && (
                                <Badge variant="success" size="sm" className="text-[10px] px-1.5 py-0">
                                  Verified Purchase
                                </Badge>
                              )}
                            </div>
                            {renderStars(review.rating)}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm text-slate-500">
                            {new Date(review.createdAt).toLocaleDateString('en-US', {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                            })}
                          </span>
                          {userReview && userReview.id === review.id && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setEditingReview(review)
                                  setReviewRating(review.rating)
                                  setReviewComment(review.comment || '')
                                  setShowReviewForm(true)
                                }}
                                className="text-xs"
                              >
                                Edit
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => deleteVendorReview(review.id)}
                                disabled={deletingReviewId === review.id}
                                className="text-xs text-red-600 hover:text-red-700"
                              >
                                {deletingReviewId === review.id ? 'Deleting...' : 'Delete'}
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                      {review.comment && (
                        <p className="text-slate-700 leading-relaxed">{review.comment}</p>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </section>
        )}

        {activeTab === 'feed' && (
          <section className="py-12 border-t border-slate-200">
            <h2 className="text-2xl font-bold text-deep-navy mb-8">Feed</h2>
            {feedLoading ? (
              <div className="space-y-4">
                {[...Array(3)].map((_, i) => (
                  <Card key={i} variant="elevated" className="p-6">
                    <div className="animate-pulse space-y-3">
                      <div className="h-4 bg-slate-200 rounded w-3/4" />
                      <div className="h-4 bg-slate-200 rounded w-full" />
                      <div className="h-4 bg-slate-200 rounded w-1/2" />
                    </div>
                  </Card>
                ))}
              </div>
            ) : feedPosts.length === 0 ? (
              <Card variant="elevated" className="p-12">
                <EmptyState
                  icon={
                    <svg className="w-12 h-12 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9a2 2 0 00-2 2v1m-4 13h10a2 2 0 002-2v-1" />
                    </svg>
                  }
                  title="No posts yet"
                  description="This vendor hasn't posted any updates yet. Check back soon!"
                />
              </Card>
            ) : (
              <div className="space-y-4">
                {feedPosts.map((post) => (
                  <Card key={post.id} variant="elevated" className="cursor-pointer" onClick={() => setSelectedPost(post)}>
                    <CardContent className="pt-6">
                      <div className="flex items-center gap-3 mb-4">
                        <div className="relative w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-700 font-semibold overflow-hidden">
                          {post.author.avatar ? (
                            <Image src={getOptimizedCloudinaryUrl(post.author.avatar, 40)} alt={post.author.name} className="object-cover w-full h-full" fill sizes="40px" unoptimized />
                          ) : (
                            post.author.name.charAt(0).toUpperCase()
                          )}
                        </div>
                        <div>
                          <p className="font-medium text-deep-navy">{post.author.name}</p>
                          <p className="text-xs text-slate-500">
                            {new Date(post.createdAt).toLocaleDateString('en-US', {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                            })}
                          </p>
                        </div>
                      </div>
                      <p className="text-slate-700 whitespace-pre-wrap leading-relaxed mb-4">{post.content}</p>
                      {post.imageUrl && (
                        <div className="relative aspect-video bg-slate-100 rounded-lg overflow-hidden mb-4">
                          <Image src={post.imageUrl} alt="Post image" className="object-cover" fill sizes="100vw" unoptimized />
                        </div>
                      )}
                      <div className="flex items-center gap-4 pt-2 border-t border-slate-100">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleLike(post.id)
                          }}
                          className={`flex items-center gap-1.5 text-sm transition-colors ${
                            likedPosts.has(post.id) ? 'text-rose-600' : 'text-slate-500 hover:text-rose-600'
                          }`}
                        >
                          <svg className="w-5 h-5" fill={likedPosts.has(post.id) ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
                          </svg>
                          <span>{post.likesCount}</span>
                        </button>
                        <span 
                          className="flex items-center gap-1.5 text-sm text-slate-500 cursor-pointer"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-3.582 9 8z" />
                          </svg>
                          <span>{post.commentsCount}</span>
                        </span>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      {selectedPost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70" onClick={() => setSelectedPost(null)}>
          <div className="bg-white rounded-2xl shadow-2xl max-w-3xl w-full max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="relative w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-700 font-semibold overflow-hidden">
                  {selectedPost.author.avatar ? (
                    <Image src={getOptimizedCloudinaryUrl(selectedPost.author.avatar, 40)} alt={selectedPost.author.name} className="object-cover w-full h-full" fill sizes="40px" unoptimized />
                  ) : (
                    selectedPost.author.name.charAt(0).toUpperCase()
                  )}
                </div>
                <div>
                  <p className="font-medium text-deep-navy">{selectedPost.author.name}</p>
                </div>
              </div>
              <button type="button" onClick={() => setSelectedPost(null)} className="p-2 rounded-full hover:bg-slate-100 transition-colors">
                <svg className="w-5 h-5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-4">
              <p className="text-slate-700 whitespace-pre-wrap leading-relaxed mb-4">{selectedPost.content}</p>
              {selectedPost.imageUrl && (
                <div 
                  className="relative aspect-video bg-slate-100 rounded-lg overflow-hidden cursor-pointer"
                  onClick={() => setLightboxImage(selectedPost.imageUrl)}
                >
                  <Image src={selectedPost.imageUrl} alt="Post image" className="object-contain w-full h-full" fill sizes="100vw" unoptimized />
                </div>
              )}
              <div className="mt-6 border-t border-slate-100 pt-4">
                <h3 className="text-sm font-semibold text-slate-900 mb-3">Comments</h3>
                {comments.length === 0 ? (
                  <p className="text-sm text-slate-500">No comments yet.</p>
                ) : (
                  <div className="space-y-3 mb-4">
                    {comments.map((comment) => (
                      <div key={comment.id} className="flex items-start gap-2">
                        <div className="relative w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-700 font-semibold flex-shrink-0 overflow-hidden">
                          {comment.author.avatar ? (
                            <Image src={getOptimizedCloudinaryUrl(comment.author.avatar, 40)} alt={comment.author.name} className="object-cover w-full h-full" fill sizes="40px" unoptimized />
                          ) : (
                            comment.author.name.charAt(0).toUpperCase()
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-slate-900">{comment.author.name}</p>
                          <p className="text-sm text-slate-700">{comment.message}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {user && (
                  <div className="flex gap-2">
                    <textarea
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      placeholder="Add a comment..."
                      className="flex-1 rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-royal-blue/50 focus:border-royal-blue transition-all duration-200 text-sm"
                      rows={2}
                    />
                    <button
                      type="button"
                      onClick={submitComment}
                      disabled={submittingComment || !commentText.trim()}
                      className="px-4 py-2 bg-royal-blue text-white rounded-xl text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed hover:bg-blue-700 transition-colors"
                    >
                      {submittingComment ? 'Posting...' : 'Post'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {lightboxImage && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90" onClick={() => setLightboxImage(null)}>
          <button type="button" onClick={() => setLightboxImage(null)} className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 transition-colors">
            <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
          <Image src={lightboxImage} alt="Full size" width={2400} height={1600} className="max-w-full max-h-full object-contain" />
        </div>
      )}
    </div>
  )
}