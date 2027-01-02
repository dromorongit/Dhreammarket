'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Card, CardHeader, CardContent } from '@/components/Card'
import { Button } from '@/components/Button'
import { Badge } from '@/components/Badge'
import { formatCurrency } from '@/lib/currency'
import { SITE_URL } from '@/lib/site-config'
import DhreamSellerBadge from '@/components/DhreamSellerBadge'
import SalesSummaryCard from '@/components/vendor/SalesSummaryCard'
import dynamic from 'next/dynamic'

interface VendorProduct {
  id: string
  name: string
  price: number
  stock: number
  status: string
  category: { name: string }
  images: Array<{ id: string; url: string; alt: string | null }>
}

interface VendorService {
  id: string
  title: string
  startingPrice: number
  status: string
  availabilityStatus: string
  category: { name: string }
}

interface DashboardStats {
  revenue: { gross: number; net: number; earnings: number; orderCount: number }
  bookings: { count: number }
  topProducts: Array<{ id: string; name: string; salesCount: number; averageRating: number }>
  topServices: Array<{ id: string; title: string }>
  followerCount: number
  reliability: {
    acceptanceRate: number
    onTimeRate: number
    completionRate: number
    noShowRate: number
    cancellationRate: number
    medianResponseMins: number
    repeatClientRate: number
    sampleSize: number
  } | null
  activePenalties: Array<{
    id: string
    type: string
    note: string | null
    createdAt: string
    booking: {
      id: string
      service: { title: string } | null
      startAt: string
      status: string
    } | null
  }>
}

const PAGE_SIZE = 10

export default function VendorDashboardPage() {
  const router = useRouter()
  const [activeTab, setActiveTab] = useState('overview')
  const [stats, setStats] = useState<DashboardStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [productsPage, setProductsPage] = useState(1)
  const [servicesPage, setServicesPage] = useState(1)
  const [allProducts, setAllProducts] = useState<VendorProduct[]>([])
  const [allServices, setAllServices] = useState<VendorService[]>([])
  const [productsLoading, setProductsLoading] = useState(false)
  const [servicesLoading, setServicesLoading] = useState(false)
  const [storeName, setStoreName] = useState<string | null>(null)
  const [storeSlug, setStoreSlug] = useState<string | null>(null)
  const [followers, setFollowers] = useState<Array<{
    id: string
    userId: string
    displayName: string
    avatar: string | null
    createdAt: string
  }>>([])
  const [followersLoading, setFollowersLoading] = useState(false)

  const fetchStore = useCallback(async () => {
    try {
      const res = await fetch('/api/store')
      if (res.ok) {
        const data = await res.json()
        setStoreName(data.store?.name ?? null)
        setStoreSlug(data.store?.slug ?? null)
      }
    } catch (err) {
      console.error('Error fetching store:', err)
    }
  }, [])

  const fetchDashboardData = useCallback(async () => {
    try {
      const res = await fetch('/api/dashboard/vendor')
      if (res.ok) {
        const data = await res.json()
        setStats(data)
      }
    } catch (err) {
      console.error('Error fetching dashboard data:', err)
    } finally {
      setLoading(false)
    }
  }, [])

  const fetchProducts = useCallback(async (page: number) => {
    try {
      setProductsLoading(true)
      const res = await fetch(`/api/products?page=${page}&limit=${PAGE_SIZE}`)
      if (res.ok) {
        const data = await res.json()
        const products = Array.isArray(data?.products) ? data.products : []
        setAllProducts(products)
      }
    } catch (err) {
      console.error('Error fetching products:', err)
    } finally {
      setProductsLoading(false)
    }
  }, [])

  const fetchServices = useCallback(async (page: number) => {
    try {
      setServicesLoading(true)
      const params = new URLSearchParams()
      params.set('page', String(page))
      params.set('limit', String(PAGE_SIZE))
      const res = await fetch(`/api/vendor/services?${params.toString()}`)
      if (res.ok) {
        const data = await res.json()
        const services = Array.isArray(data?.services) ? data.services : []
        setAllServices(services)
      }
    } catch (err) {
      console.error('Error fetching services:', err)
    } finally {
      setServicesLoading(false)
    }
  }, [])

  const fetchFollowers = useCallback(async () => {
    try {
      setFollowersLoading(true)
      const res = await fetch('/api/vendor/followers')
      if (res.ok) {
        const data = await res.json()
        setFollowers(Array.isArray(data?.followers) ? data.followers : [])
      }
    } catch (err) {
      console.error('Error fetching followers:', err)
    } finally {
      setFollowersLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchDashboardData()
    fetchStore()
  }, [fetchDashboardData, fetchStore])

  useEffect(() => {
    if (activeTab === 'products') {
      fetchProducts(productsPage)
    }
  }, [activeTab, productsPage, fetchProducts])

  useEffect(() => {
    if (activeTab === 'services') {
      fetchServices(servicesPage)
    }
  }, [activeTab, servicesPage, fetchServices])

  useEffect(() => {
    if (activeTab === 'followers') {
      fetchFollowers()
    }
  }, [activeTab, fetchFollowers])

  const totalProductPages = Math.ceil(allProducts.length / PAGE_SIZE)
  const totalServicePages = Math.ceil(allServices.length / PAGE_SIZE)
  const paginatedProducts = allProducts.slice(0, PAGE_SIZE)
  const paginatedServices = allServices.slice(0, PAGE_SIZE)

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return '—'
    return new Date(dateStr).toLocaleDateString('en-GH', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  }

  const reliability = stats?.reliability
  const activePenalties = stats?.activePenalties || []
  const checkIns = reliability?.sampleSize ?? 0

  const penaltyTypeLabel = (type: string) => {
    if (type === 'PROVIDER_NO_SHOW') return 'Provider No-show'
    if (type === 'VENDOR_CANCEL') return 'Vendor Cancellation'
    return type
  }

  const getProductStatusBadge = (status: string) => {
    switch (status) {
      case 'PUBLISHED':
        return <Badge variant="success" size="sm">Published</Badge>
      case 'DRAFT':
        return <Badge variant="default" size="sm">Draft</Badge>
      case 'ARCHIVED':
        return <Badge variant="secondary" size="sm">Archived</Badge>
      default:
        return <Badge variant="default" size="sm">{status}</Badge>
    }
  }

  const getServiceStatusBadge = (status: string) => {
    switch (status) {
      case 'PUBLISHED':
        return <Badge variant="success" size="sm">Published</Badge>
      case 'DRAFT':
        return <Badge variant="default" size="sm">Draft</Badge>
      default:
        return <Badge variant="default" size="sm">{status}</Badge>
    }
  }

  const getAvailabilityBadge = (status: string) => {
    switch (status) {
      case 'AVAILABLE':
        return <Badge variant="success" size="sm">Available</Badge>
      case 'BUSY':
        return <Badge variant="warning" size="sm">Busy</Badge>
      case 'UNAVAILABLE':
        return <Badge variant="danger" size="sm">Unavailable</Badge>
      default:
        return <Badge variant="default" size="sm">{status}</Badge>
    }
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <h1 className="text-3xl font-bold text-deep-navy mb-8">Vendor Dashboard</h1>

        {storeName && (
          <div className="flex items-center gap-2 mb-8">
            <span className="text-lg font-medium text-slate-700">{storeName}</span>
            <DhreamSellerBadge className="h-6 w-auto max-w-none" />
          </div>
        )}

        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 mb-8">
          <p className="text-sm text-blue-800">
            Vendors pay a 1% platform commission on all completed orders. Manual orders: 0% commission. Payouts are processed after 2 business days.
          </p>
        </div>

         {/* Quick Actions */}
         <Card variant="elevated" className="mb-8">
           <CardContent className="p-6">
             <h3 className="text-lg font-semibold text-deep-navy mb-4">Quick Actions</h3>
             <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                 <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                   <Link href="/dashboard/vendor/feed">
                     <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                       <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                         <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9a2 2 0 00-2 2v1m-4 13h10a2 2 0 002-2v-1" />
                       </svg>
                     </div>
                     <span className="text-sm font-medium text-slate-700">Post to Feed</span>
                   </Link>
                 </Button>
                 <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                   <Link href="/dashboard/vendor/products">
                     <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-cyan-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                       <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                         <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                       </svg>
                     </div>
                     <span className="text-sm font-medium text-slate-700">Manage Products</span>
                   </Link>
                 </Button>
                <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                  <Link href="/dashboard/vendor/services">
                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                      <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 13.255A23.931 23.931 0 0112 21c-2.794 0-5.37-.634-7.74-1.746M9 12a4 4 0 11-8 0 4 4 0 018 0z" />
                      </svg>
                    </div>
                     <span className="text-sm font-medium text-slate-700">Manage Services</span>
                   </Link>
                 </Button>
                 <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                   <Link href="/dashboard/vendor/store">
                     <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                       <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                         <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 21h16M5 21V7l8-4 8 4v14M9 21v-6h6v6" />
                       </svg>
                     </div>
                     <span className="text-sm font-medium text-slate-700">Manage Store</span>
                   </Link>
                 </Button>
                 <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                   <Link href="/dashboard/vendor/orders">
                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                      <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01" />
                      </svg>
                    </div>
                    <span className="text-sm font-medium text-slate-700">View Orders</span>
                  </Link>
                </Button>
                <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                  <Link href="/dashboard/vendor/service-requests">
                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-500 to-pink-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                      <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                      </svg>
                    </div>
                    <span className="text-sm font-medium text-slate-700">View Bookings</span>
                  </Link>
                </Button>
                  <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                    <Link href="/dashboard/vendor/advertising">
                      <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-rose-500 to-red-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                        <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z" />
                        </svg>
                      </div>
                      <span className="text-sm font-medium text-slate-700">Advertising</span>
                    </Link>
                  </Button>
                  <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                    <Link href="/dashboard/vendor/quick-sale">
                      <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                        <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                        </svg>
                      </div>
                      <span className="text-sm font-medium text-slate-700">Quick Sale</span>
                    </Link>
                  </Button>
                  <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                    <Link href="/dashboard/vendor/customers">
                      <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                        <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" />
                        </svg>
                      </div>
                      <span className="text-sm font-medium text-slate-700">Customers</span>
                    </Link>
                  </Button>
                 <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                   <Link href="/dashboard/vendor/sales">
                     <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-blue-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                       <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                         <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                       </svg>
                     </div>
                     <span className="text-sm font-medium text-slate-700">Sales &amp; Profit</span>
                   </Link>
                 </Button>
                 <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                   <Link href="/dashboard/vendor/products/costs">
                     <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-slate-600 to-slate-800 flex items-center justify-center group-hover:scale-110 transition-transform">
                       <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                         <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                       </svg>
                     </div>
                     <span className="text-sm font-medium text-slate-700">Product Costs</span>
                   </Link>
                 </Button>
                  <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                   <Link href="/dashboard/vendor/subscription">
                     <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                       <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                         <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
                       </svg>
                     </div>
                     <span className="text-sm font-medium text-slate-700">Subscription</span>
                   </Link>
                 </Button>
                 <Button asChild variant="ghost" className="flex flex-col items-center gap-2 p-4 hover:bg-slate-50 group w-full">
                   <Link href="/dashboard/vendor/settings">
                     <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-slate-500 to-slate-600 flex items-center justify-center group-hover:scale-110 transition-transform">
                       <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                         <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                       </svg>
                     </div>
                     <span className="text-sm font-medium text-slate-700">Account Settings</span>
                   </Link>
                 </Button>
              </div>
           </CardContent>
         </Card>

        <div className="overflow-x-auto overflow-y-hidden scrollbar-hide scroll-smooth snap-x snap-mandatory -mx-4 px-4 sm:-mx-0 sm:px-0 mb-8 pb-2">
          <div className="flex gap-2 whitespace-nowrap flex-nowrap touch-pan-x" style={{ WebkitOverflowScrolling: 'touch' }}>
             {['overview', 'analytics', 'sales', 'costs', 'products', 'services', 'coupons', 'followers', 'advertising', 'quick-sale', 'customers'].map((tab) => (
               <button
                 key={tab}
                 onClick={() => {
                   if (tab === 'advertising') {
                     router.push('/dashboard/vendor/advertising')
                   } else if (tab === 'sales') {
                     router.push('/dashboard/vendor/sales')
                   } else if (tab === 'costs') {
                     router.push('/dashboard/vendor/products/costs')
                   } else {
                     setActiveTab(tab)
                   }
                 }}
                 className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors flex-shrink-0 ${
                   activeTab === tab
                     ? 'border-royal-blue text-royal-blue'
                     : 'border-transparent text-gray-500 hover:text-gray-700'
                 }`}
               >
                 {tab === 'advertising'
                   ? 'Advertising'
                   : tab === 'costs'
                     ? 'Costs'
                     : tab === 'sales'
                       ? 'Sales'
                       : tab.replace(/-/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase())}
               </button>
             ))}
          </div>
        </div>

         {activeTab === 'overview' && (
           <div className="space-y-8">
             {storeSlug && (
               <Card>
                 <CardHeader>
                   <h3 className="text-lg font-semibold text-deep-navy">Your Store URL</h3>
                 </CardHeader>
                 <CardContent>
                   <p className="text-sm text-slate-500 mb-3">Share this link with customers to direct them to your store.</p>
                   <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
                     <p className="flex-1 text-sm font-mono bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5 break-all select-all">
                       {`${SITE_URL}/vendor/${storeSlug}`}
                     </p>
                     <div className="flex items-center gap-2 flex-shrink-0">
                       <CopyLinkButton storeUrl={`${SITE_URL}/vendor/${storeSlug}`} />
                       <ShareButton storeUrl={`${SITE_URL}/vendor/${storeSlug}`} storeName={storeName ?? undefined} />
                     </div>
                   </div>
                 </CardContent>
               </Card>
             )}

             <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            <Card>
              <Card.Header>
                <h3 className="font-semibold text-deep-navy">Revenue</h3>
              </Card.Header>
              <Card.Content>
                <p className="text-2xl font-bold text-royal-blue">
                  {loading ? 'GH₵ 0.00' : formatCurrency(stats?.revenue?.gross ?? 0)}
                </p>
                <p className="text-sm text-gray-500">This month</p>
              </Card.Content>
            </Card>

            <Card>
              <Card.Header>
                <h3 className="font-semibold text-deep-navy">Orders</h3>
              </Card.Header>
              <Card.Content>
                <p className="text-2xl font-bold text-deep-navy">{loading ? '0' : (stats?.revenue?.orderCount ?? 0)}</p>
                <p className="text-sm text-gray-500">This month</p>
              </Card.Content>
            </Card>

            <Card>
              <Card.Header>
                <h3 className="font-semibold text-deep-navy">Followers</h3>
              </Card.Header>
              <Card.Content>
                <p className="text-2xl font-bold text-deep-navy">{loading ? '0' : (stats?.followerCount ?? 0)}</p>
                <p className="text-sm text-gray-500">Total followers</p>
              </Card.Content>
            </Card>

            <Card>
              <Card.Header>
                <h3 className="font-semibold text-deep-navy">Conversion Rate</h3>
              </Card.Header>
              <Card.Content>
                <p className="text-2xl font-bold text-royal-blue">0%</p>
                <p className="text-sm text-gray-500">Views to purchases</p>
              </Card.Content>
            </Card>
           </div>

              <SalesSummaryCard />

              {/* Reliability panel */}
              <Card variant="elevated" className="mb-8">
                <CardContent className="p-6">
                  <h3 className="text-lg font-semibold text-deep-navy mb-4">Reliability</h3>
                  {!reliability ? (
                    <p className="text-slate-500">
                      Reliability metrics will appear here once you have completed bookings.
                    </p>
                  ) : checkIns < 5 ? (
                    <div className="space-y-2">
                      <p className="text-slate-600">New provider</p>
                      <p className="text-sm text-slate-500">
                        Based on {checkIns} check-in{checkIns !== 1 ? 's' : ''} &mdash; not enough
                        bookings yet to compute a reliable score.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
                        <Card padding="md">
                          <CardContent className="p-0">
                            <p className="text-xs text-slate-500">Acceptance Rate</p>
                            <p className="text-xl font-bold text-deep-navy">{reliability.acceptanceRate}%</p>
                          </CardContent>
                        </Card>
                        <Card padding="md">
                          <CardContent className="p-0">
                            <p className="text-xs text-slate-500">On-time Rate</p>
                            <p className="text-xl font-bold text-deep-navy">{reliability.onTimeRate}%</p>
                          </CardContent>
                        </Card>
                        <Card padding="md">
                          <CardContent className="p-0">
                            <p className="text-xs text-slate-500">Completion Rate</p>
                            <p className="text-xl font-bold text-deep-navy">{reliability.completionRate}%</p>
                          </CardContent>
                        </Card>
                        <Card padding="md">
                          <CardContent className="p-0">
                            <p className="text-xs text-slate-500">No-show Rate</p>
                            <p className="text-xl font-bold text-deep-navy">{reliability.noShowRate}%</p>
                          </CardContent>
                        </Card>
                      </div>
                      <p className="text-sm text-slate-500 mb-1">
                        Based on {checkIns} check-in{checkIns !== 1 ? 's' : ''}. Median response:
                        {reliability.medianResponseMins} min &middot; Repeat client rate:
                        {reliability.repeatClientRate}% &middot; Cancellation rate:
                        {reliability.cancellationRate}%
                      </p>
                    </>
                  )}

                  {activePenalties.length > 0 ? (
                    <div className="mt-6">
                      <h4 className="text-sm font-semibold text-rose-800 mb-2 flex items-center gap-1">
                        Active Penalties
                      </h4>
                      <div className="space-y-3">
                        {activePenalties.map((p) => (
                          <Card key={p.id} className="border-rose-200 bg-rose-50/50">
                            <CardContent className="p-4">
                              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                                <div>
                                  <p className="text-sm font-semibold text-rose-900">
                                    {penaltyTypeLabel(p.type)}
                                  </p>
                                  <p className="text-sm text-rose-700">
                                    {p.note || 'No explanation provided.'}
                                  </p>
                                  {p.booking && (
                                    <p className="text-xs text-rose-600 mt-1">
                                      Booking #{p.booking.id.slice(-6)} &middot; {p.booking.service?.title || 'Service'}
                                      &middot; {formatDate(p.booking.startAt)}
                                    </p>
                                  )}
                                </div>
                                <Badge variant="danger" size="sm">Active</Badge>
                              </div>
                            </CardContent>
                          </Card>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </div>
          )}

        {activeTab === 'analytics' && (
          <div>
            <h2 className="text-xl font-bold text-deep-navy mb-6">Analytics</h2>
            <p className="text-gray-500">Detailed analytics will appear here</p>
          </div>
        )}

        {activeTab === 'products' && (
          <div>
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-xl font-bold text-deep-navy">My Products</h2>
              <Link href="/dashboard/vendor/products" className="text-royal-blue hover:underline">
                Manage Products
              </Link>
            </div>
            <Card>
              <CardContent className="p-4">
                <p className="text-sm text-gray-500 mb-4">
                  Total Products: {allProducts.length}
                </p>
              </CardContent>
            </Card>
            {productsLoading ? (
              <div className="text-center py-8">Loading products...</div>
            ) : paginatedProducts.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12">
                  <p className="text-gray-500">No products found.</p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                {paginatedProducts.map((product) => (
                  <Card key={product.id}>
                    <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center gap-4">
                      <div className="flex-1 min-w-0">
                        <h3 className="font-semibold text-deep-navy truncate">{product.name}</h3>
                        <p className="text-sm text-gray-500">{product.category?.name ?? 'No category'}</p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-sm font-medium text-deep-navy">
                          {formatCurrency(product.price)}
                        </span>
                        {getProductStatusBadge(product.status)}
                        <span className="text-sm text-gray-500">Stock: {product.stock}</span>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
            {totalProductPages > 1 && (
              <div className="flex items-center justify-center gap-4 mt-6">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setProductsPage((p) => Math.max(1, p - 1))}
                  disabled={productsPage <= 1}
                >
                  Previous
                </Button>
                <span className="text-sm text-gray-500">
                  Page {productsPage} of {totalProductPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setProductsPage((p) => Math.min(totalProductPages, p + 1))}
                  disabled={productsPage >= totalProductPages}
                >
                  Next
                </Button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'services' && (
          <div>
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-xl font-bold text-deep-navy">My Services</h2>
              <Link href="/dashboard/vendor/services" className="text-royal-blue hover:underline">
                Manage Services
              </Link>
            </div>
            <Card>
              <CardContent className="p-4">
                <p className="text-sm text-gray-500 mb-4">
                  Total Services: {allServices.length}
                </p>
              </CardContent>
            </Card>
            {servicesLoading ? (
              <div className="text-center py-8">Loading services...</div>
            ) : paginatedServices.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12">
                  <p className="text-gray-500">No services found.</p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                {paginatedServices.map((service) => (
                  <Card key={service.id}>
                    <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center gap-4">
                      <div className="flex-1 min-w-0">
                        <h3 className="font-semibold text-deep-navy truncate">{service.title}</h3>
                        <p className="text-sm text-gray-500">{service.category?.name ?? 'No category'}</p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-sm font-medium text-deep-navy">
                          {formatCurrency(service.startingPrice)}
                        </span>
                        {getServiceStatusBadge(service.status)}
                        {getAvailabilityBadge(service.availabilityStatus)}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
            {totalServicePages > 1 && (
              <div className="flex items-center justify-center gap-4 mt-6">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setServicesPage((p) => Math.max(1, p - 1))}
                  disabled={servicesPage <= 1}
                >
                  Previous
                </Button>
                <span className="text-sm text-gray-500">
                  Page {servicesPage} of {totalServicePages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setServicesPage((p) => Math.min(totalServicePages, p + 1))}
                  disabled={servicesPage >= totalServicePages}
                >
                  Next
                </Button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'coupons' && (
          <div>
            <h2 className="text-xl font-bold text-deep-navy mb-6">Coupon Performance</h2>
            <p className="text-gray-500">Coupon analytics will appear here</p>
          </div>
        )}

        {activeTab === 'followers' && (
          <div>
            <h2 className="text-xl font-bold text-deep-navy mb-6">Followers</h2>
            {followersLoading ? (
              <div className="text-center py-8 text-gray-500">Loading followers...</div>
            ) : followers.length === 0 ? (
              <Card>
                <CardContent className="text-center py-12">
                  <p className="text-gray-500">You don&apos;t have any followers yet</p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-3">
                {followers.map((follower) => (
                  <Card key={follower.id}>
                    <CardContent className="p-4 flex items-center gap-4">
                      <div className="relative w-10 h-10 bg-gray-200 rounded-full overflow-hidden flex items-center justify-center flex-shrink-0">
                        {follower.avatar ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={follower.avatar} alt={follower.displayName} className="object-cover w-full h-full" />
                        ) : (
                          <span className="text-sm font-semibold text-gray-500">
                            {follower.displayName.charAt(0).toUpperCase()}
                          </span>
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-deep-navy truncate">{follower.displayName}</p>
                        <p className="text-xs text-gray-500">
                          Following since {new Date(follower.createdAt).toLocaleDateString('en-GH', { month: 'short', day: 'numeric', year: 'numeric' })}
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'advertising' && (
          <div>
            <h2 className="text-xl font-bold text-deep-navy mb-6">Advertising</h2>
            <p className="text-gray-500">Manage your advertising campaigns</p>
          </div>
        )}
      </div>
    </div>
  )
}

function CopyLinkButton({ storeUrl }: { storeUrl: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    if (!storeUrl) return
    try {
      await navigator.clipboard.writeText(storeUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={handleCopy}
      className="flex items-center gap-1.5"
    >
      {copied ? (
        <>
          <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          Copied!
        </>
      ) : (
        <>
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
          Copy Link
        </>
      )}
    </Button>
  )
}

function ShareButton({ storeUrl, storeName }: { storeUrl: string; storeName?: string }) {
  const [copied, setCopied] = useState(false)
  const [shareSupported, setShareSupported] = useState(false)

  useEffect(() => {
    setShareSupported(typeof navigator !== 'undefined' && typeof navigator.share === 'function')
  }, [])

  const handleShare = async () => {
    if (!storeUrl) return
    if (shareSupported) {
      try {
        await navigator.share({
          title: storeName ? `${storeName} - Dhream Market` : 'Dhream Market Store',
          text: storeName ? `Check out ${storeName} on Dhream Market` : 'Check out this store on Dhream Market',
          url: storeUrl,
        })
        return
      } catch {
        // user cancelled or share failed, fall through to clipboard fallback
      }
    }
    try {
      await navigator.clipboard.writeText(storeUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <Button
      variant="primary"
      size="sm"
      onClick={handleShare}
      className="flex items-center gap-1.5"
    >
      {copied ? (
        <>
          <svg className="w-4 h-4 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          Copied!
        </>
      ) : shareSupported ? (
        <>
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.5 9 12c0-.828-.448-1.5-1-1.5s-1 .672-1 1.5c0 .5.114.938.316 1.342m0 0a2.5 2.5 0 010 3.316m0-3.316a2.5 2.5 0 013.536 0m0 0a2.5 2.5 0 013.536 0M5.634 9.342a2.5 2.5 0 013.536 0m0 0a2.5 2.5 0 013.536 0m9.832 0a2.5 2.5 0 00-3.536 0m0 0a2.5 2.5 0 00-3.536 0" />
          </svg>
          Share
        </>
      ) : (
        <>
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.5 9 12c0-.828-.448-1.5-1-1.5s-1 .672-1 1.5c0 .5.114.938.316 1.342m0 0a2.5 2.5 0 010 3.316m0-3.316a2.5 2.5 0 013.536 0m0 0a2.5 2.5 0 013.536 0M5.634 9.342a2.5 2.5 0 013.536 0m0 0a2.5 2.5 0 013.536 0m9.832 0a2.5 2.5 0 00-3.536 0m0 0a2.5 2.5 0 00-3.536 0" />
          </svg>
          Share
        </>
      )}
    </Button>
  )
}