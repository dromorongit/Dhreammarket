'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import { Button } from './Button'
import { Badge } from './Badge'
import { SearchDropdown } from './SearchDropdown'
import { useCart } from '@/lib/CartContext'
import { getReturnsNavItems } from '@/lib/returns/ui/navigation'
import { FiHeart } from 'react-icons/fi'
import { getBlurDataURL, NAV_LOGO_SIZES } from '@/lib/image-utils'

// Media query hook for 1440px breakpoint
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false)
  useEffect(() => {
    const media = window.matchMedia(query)
    if (media.matches !== matches) setMatches(media.matches)
    const listener = () => setMatches(media.matches)
    media.addEventListener('change', listener)
    return () => media.removeEventListener('change', listener)
  }, [matches, query])
  return matches
}

interface MoreDropdownProps {
  items: { href: string; label: string }[]
}

function MoreDropdown({ items }: MoreDropdownProps) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    if (open) {
      document.addEventListener('mousedown', handleClickOutside)
      return () => document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [open])

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="relative px-2.5 py-2 text-sm font-medium text-slate-600 hover:text-deep-navy transition-colors duration-200 group flex items-center gap-1"
        aria-expanded={open}
        aria-haspopup="true"
      >
        <span>More</span>
        <svg className={`w-4 h-4 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
        <span className="absolute bottom-0 left-3 right-3 h-0.5 bg-gradient-to-r from-royal-blue to-premium-gold rounded-full transform scale-x-0 group-hover:scale-x-100 transition-transform duration-300"></span>
      </button>
      {open && (
        <div className="absolute right-0 mt-1 w-40 bg-white rounded-xl shadow-premium border border-slate-200 py-2 z-[100] animate-fade-in-up">
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors"
            >
              {item.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}

interface User {
  userId: string
  role: string
  email: string
  profile?: {
    firstName: string
    lastName: string
  }
  store?: {
    id: string
    name: string
  }
}

interface Notification {
  id: string
  type: 'order' | 'payment' | 'system' | 'review'
  title: string
  message: string
  isRead: boolean
  createdAt: string
}

function getDisplayName(user: User | null): string {
  if (!user) return ''
  
  if (user.role === 'VENDOR') {
    if (user.store?.name) return user.store.name
  }

  if (user.role === 'CUSTOMER') {
    if (user.profile?.firstName) return user.profile.firstName
    return 'Account'
  }

  if (user.profile?.firstName && user.profile?.lastName) {
    return `${user.profile.firstName} ${user.profile.lastName}`
  }
  return user.email
}

function getAvatarInitials(user: User | null): string {
  if (!user) return ''
  
  if (user.role === 'VENDOR' && user.store?.name) {
    const words = user.store.name.trim().split(/\s+/)
    if (words.length >= 2) {
      return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase()
    }
    return user.store.name.charAt(0).toUpperCase()
  }
  
  if (user.profile?.firstName?.charAt(0)) return user.profile.firstName.charAt(0).toUpperCase()
  if (user.profile?.lastName?.charAt(0)) return user.profile.lastName.charAt(0).toUpperCase()
  if (user.email?.charAt(0)) return user.email.charAt(0).toUpperCase()
  return ''
}

export function Navbar({ returnsFlowEnabled = false }: { returnsFlowEnabled?: boolean } = {}) {
  const queryClient = useQueryClient()
  const router = useRouter()
  const [user, setUser] = useState<User | null>(null)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  
  const { cartTotalQuantity } = useCart()
  
  const [wishlistCount, setWishlistCount] = useState(0)
  
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const notificationRef = useRef<HTMLDivElement>(null)
  const [userMenuOpen, setUserMenuOpen] = useState(false)
  const userMenuRef = useRef<HTMLDivElement>(null)

  const { data: userData } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: async () => {
      const response = await fetch('/api/auth/me')
      if (!response.ok) throw new Error('Failed to fetch user')
      const data = await response.json()
      return data.user
    },
  })

  useEffect(() => {
    if (userData !== undefined) {
      setUser(userData)
    }
  }, [userData])

  const { data: notificationsData } = useQuery({
    queryKey: ['notifications'],
    queryFn: async () => {
      const response = await fetch('/api/notifications')
      if (!response.ok) throw new Error('Failed to fetch notifications')
      const data = await response.json()
      return data
    },
    enabled: !!user,
  })

  useEffect(() => {
    if (notificationsData) {
      setNotifications(notificationsData.notifications ?? [])
      setUnreadCount(notificationsData.unreadCount ?? 0)
    }
  }, [notificationsData])

  const { data: wishlistData } = useQuery({
    queryKey: ['wishlist'],
    queryFn: async () => {
      const response = await fetch('/api/wishlist')
      if (!response.ok) throw new Error('Failed to fetch wishlist')
      const data = await response.json()
      return data
    },
    enabled: !!user,
  })

  useEffect(() => {
    if (wishlistData) {
      setWishlistCount(wishlistData.wishlist?.items?.length ?? 0)
    }
  }, [wishlistData])

  useEffect(() => {
    const handleWishlistUpdate = () => {
      queryClient.invalidateQueries({ queryKey: ['wishlist'] })
    }
    
    window.addEventListener('wishlist-updated', handleWishlistUpdate as EventListener)
    
    return () => {
      window.removeEventListener('wishlist-updated', handleWishlistUpdate as EventListener)
    }
  }, [queryClient])

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (notificationRef.current && !notificationRef.current.contains(event.target as Node)) {
        setNotificationsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  useEffect(() => {
    function handleUserMenuClickOutside(event: MouseEvent) {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setUserMenuOpen(false)
      }
    }
    if (userMenuOpen) {
      document.addEventListener('mousedown', handleUserMenuClickOutside)
      return () => document.removeEventListener('mousedown', handleUserMenuClickOutside)
    }
  }, [userMenuOpen])

  useEffect(() => {
    if (mobileMenuOpen) {
      const previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      return () => {
        document.body.style.overflow = previousOverflow
      }
    }
  }, [mobileMenuOpen])

  const markAsRead = async (notificationId?: string) => {
    try {
      const response = await fetch('/api/notifications', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          notificationId,
          markAllRead: !notificationId,
        }),
      })
      if (response.ok) {
        queryClient.invalidateQueries({ queryKey: ['notifications'] })
      }
    } catch (error) {
      console.error('Error marking notification as read:', error)
    }
  }

  const formatNotificationDate = (dateString: string) => {
    const date = new Date(dateString)
    const now = new Date()
    const diffMs = now.getTime() - date.getTime()
    const diffMins = Math.floor(diffMs / 60000)
    const diffHours = Math.floor(diffMs / 3600000)
    const diffDays = Math.floor(diffMs / 86400000)

    if (diffMins < 1) return 'Just now'
    if (diffMins < 60) return `${diffMins}m ago`
    if (diffHours < 24) return `${diffHours}h ago`
    if (diffDays < 7) return `${diffDays}d ago`
    return date.toLocaleDateString()
  }

  const getNotificationIcon = (type: Notification['type']) => {
    switch (type) {
      case 'order':
        return '<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"/></svg>'
      case 'payment':
        return '<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>'
      case 'system':
        return '<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>'
      case 'review':
        return '<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"/></svg>'
      default:
        return '<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/></svg>'
    }
  }

  const closeMobileMenu = () => {
    setMobileMenuOpen(false)
  }

  const navigateAndCloseMobileMenu = (href: string) => {
    closeMobileMenu()
    router.push(href)
  }

  const closeMobileSearch = () => {
    setMobileSearchOpen(false)
  }

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' })
    setUser(null)
    router.push('/')
    router.refresh()
    setMobileMenuOpen(false)
  }

  const isBelow1440 = useMediaQuery('(max-width: 1439px)')

  const moreNavItems = [
    { href: '/about', label: 'About' },
    { href: '/contact', label: 'Contact' },
    { href: '/help', label: 'Support' },
  ]

  const mainNavItems = [
    { href: '/', label: 'Home' },
    { href: '/marketplace', label: 'Marketplace' },
    { href: '/app-waitlist', label: 'Get App', highlight: true },
  ]

  return (
    <nav className="sticky top-0 z-50 bg-white/80 backdrop-blur-xl border-b border-slate-200/50 shadow-sm">
      {/* Full width with small side padding */}
      <div className="w-full px-4 sm:px-6">
        <div className="flex justify-between h-16 sm:h-20 items-center">
          {/* Logo - near left edge */}
          <div className="flex-shrink-0 flex items-center">
            <Link href="/" className="flex items-center gap-2 sm:gap-3 group" onClick={() => { closeMobileMenu(); closeMobileSearch(); }}>
              <div className="relative w-16 h-16 sm:w-20 sm:h-20">
                <Image
                  src="/assets/images/dhreammarket.png"
                  alt="Dhream Market Logo"
                  fill
                  className="object-contain"
                  priority
                  sizes={NAV_LOGO_SIZES}
                  placeholder="blur"
                  blurDataURL={getBlurDataURL()}
                />
              </div>
              <div className="flex flex-col items-start">
                <span className="text-base sm:text-xl font-bold bg-gradient-to-r from-deep-navy to-royal-blue bg-clip-text text-transparent group-hover:from-royal-blue group-hover:to-deep-navy transition-colors duration-300">
                  Dhream Market
                </span>
                <span className="text-[9px] sm:text-[10px] font-medium text-muted-text tracking-widest uppercase hidden sm:block">
                  Trusted Home of Ghanaian Trade
                </span>
              </div>
            </Link>
          </div>

          {/* Center: Search bar with flex-1, min-width 240px, sensible max-width */}
          <div className="hidden lg:block flex-1 min-w-[240px] max-w-[480px] mx-6 lg:mx-8 flex justify-center">
            <SearchDropdown />
          </div>

          {/* Right: Navigation + Auth - near right edge */}
          <div className="hidden lg:flex lg:items-center lg:space-x-2">
            {/* Main Navigation */}
            <div className="flex items-center space-x-1">
              {mainNavItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`relative px-2.5 py-2 text-sm font-medium transition-colors duration-200 group ${
                    item.highlight
                      ? 'text-dhream-orange hover:text-dhream-orange-deep'
                      : 'text-slate-600 hover:text-deep-navy'
                  }`}
                >
                  <span>{item.label}</span>
                  <span className={`absolute bottom-0 left-3 right-3 h-0.5 rounded-full transform scale-x-0 group-hover:scale-x-100 transition-transform duration-300 ${
                    item.highlight
                      ? 'bg-gradient-to-r from-dhream-orange to-dhream-orange-deep'
                      : 'bg-gradient-to-r from-royal-blue to-premium-gold'
                  }`}></span>
                </Link>
              ))}

              {/* More dropdown (visible below 1440px) or inline items (above 1440px) */}
              {isBelow1440 ? (
                <MoreDropdown items={moreNavItems} />
              ) : (
                <>
                  {moreNavItems.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className="relative px-2.5 py-2 text-sm font-medium text-slate-600 hover:text-deep-navy transition-colors duration-200 group"
                    >
                      <span>{item.label}</span>
                      <span className="absolute bottom-0 left-3 right-3 h-0.5 bg-gradient-to-r from-royal-blue to-premium-gold rounded-full transform scale-x-0 group-hover:scale-x-100 transition-transform duration-300"></span>
                    </Link>
                  ))}
                </>
              )}

              {/* Cart & Wishlist (when logged in) */}
              {user && user.role !== 'INFLUENCER' && (
                <>
                  <Link
                    href="/cart"
                    className="relative px-2.5 py-2 text-sm font-medium text-slate-600 hover:text-deep-navy transition-colors duration-200 group"
                  >
                    <span className="flex items-center gap-1.5">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 010 4m0-2a2 2 0 01-2 2m2 2v1a2 2 0 002 2h2" />
                      </svg>
                      Cart
                    </span>
                    {cartTotalQuantity > 0 && (
                      <span className="absolute -top-1 -right-1 bg-gradient-to-r from-rose-500 to-red-500 text-white text-[10px] font-bold min-w-[18px] h-4 rounded-full flex items-center justify-center px-0.5 animate-scale-in">
                        {cartTotalQuantity > 99 ? '99+' : cartTotalQuantity}
                      </span>
                    )}
                  </Link>
                  <Link
                    href="/dashboard/customer/wishlist"
                    className="relative px-2.5 py-2 text-sm font-medium text-slate-600 hover:text-deep-navy transition-colors duration-200 group"
                  >
                    <span className="flex items-center gap-1.5">
                      <FiHeart className="w-4 h-4" />
                      Wishlist
                    </span>
                    {wishlistCount > 0 && (
                      <span className="absolute -top-1 -right-1 bg-gradient-to-r from-pink-500 to-rose-500 text-white text-[10px] font-bold min-w-[18px] h-4 rounded-full flex items-center justify-center px-0.5 animate-scale-in">
                        {wishlistCount > 99 ? '99+' : wishlistCount}
                      </span>
                    )}
                  </Link>
                </>
              )}
            </div>

            {/* Auth & User Actions */}
            <div className="flex items-center space-x-2 ml-2 border-l border-slate-200 pl-2">
              {user ? (
                <>
                  {/* Notifications */}
                  <div className="relative" ref={notificationRef}>
                    <button
                      onClick={() => setNotificationsOpen(!notificationsOpen)}
                      className="relative p-1.5 text-slate-500 hover:text-deep-navy transition-colors duration-200 rounded-full hover:bg-slate-100"
                      aria-label="Notifications"
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                      </svg>
                      {unreadCount > 0 && (
                        <span className="absolute -top-0.5 -right-0.5 w-5 h-5 bg-gradient-to-r from-rose-500 to-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center">
                          {unreadCount > 9 ? '9+' : unreadCount}
                        </span>
                      )}
                    </button>

                    {/* Notifications Dropdown */}
                    {notificationsOpen && (
                      <div className="absolute right-0 mt-2 w-80 bg-white rounded-2xl shadow-premium-xl border border-slate-200 z-50 overflow-hidden animate-fade-in-up">
                        <div className="p-4 border-b border-slate-100 flex justify-between items-center bg-slate-50/50">
                          <h3 className="font-semibold text-deep-navy">Notifications</h3>
                          {unreadCount > 0 && (
                            <button
                              onClick={() => markAsRead()}
                              className="text-xs font-medium text-royal-blue hover:text-royal-blue/80 transition-colors"
                            >
                              Mark all read
                            </button>
                          )}
                        </div>
                        <div className="max-h-96 overflow-y-auto">
                          {notifications.length === 0 ? (
                            <div className="p-8 text-center">
                              <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-slate-100 flex items-center justify-center">
                                <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                                </svg>
                              </div>
                              <p className="text-slate-500 text-sm">No notifications yet</p>
                            </div>
                          ) : (
                            notifications.slice(0, 10).map((notification) => (
                              <div
                                key={notification.id}
                                onClick={() => !notification.isRead && markAsRead(notification.id)}
                                className={`p-4 border-b border-slate-100 cursor-pointer transition-colors duration-150 flex gap-3 ${!notification.isRead ? 'bg-royal-blue/5' : 'hover:bg-slate-50'}
                                  ${notification.isRead ? 'opacity-60' : ''}`}
                              >
                                <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center flex-shrink-0" dangerouslySetInnerHTML={{ __html: getNotificationIcon(notification.type) }} />
                                <div className="flex-1 min-w-0">
                                  <div className="flex justify-between items-start gap-2">
                                    <p className={`text-sm font-medium ${!notification.isRead ? 'text-deep-navy' : 'text-slate-600'}`}>
                                      {notification.title}
                                    </p>
                                    <span className="text-[11px] text-slate-400 flex-shrink-0">
                                      {formatNotificationDate(notification.createdAt)}
                                    </span>
                                  </div>
                                  <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">
                                    {notification.message}
                                  </p>
                                  {!notification.isRead && (
                                    <span className="inline-block w-1.5 h-1.5 bg-royal-blue rounded-full mt-2"></span>
                                  )}
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* User Menu */}
                  <div className="relative" ref={userMenuRef}>
                    <button
                      type="button"
                      onClick={() => setUserMenuOpen(!userMenuOpen)}
                      className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-slate-100 transition-colors duration-200"
                      aria-expanded={userMenuOpen}
                      aria-haspopup="true"
                    >
                      <div className="w-7 h-7 rounded-full bg-gradient-to-br from-royal-blue to-purple-600 flex items-center justify-center text-white text-xs font-semibold flex-shrink-0">
                        {getAvatarInitials(user)}
                      </div>
                      <span className="text-sm font-medium text-slate-700 hidden sm:inline truncate max-w-[140px] lg:max-w-[180px]">
                        {getDisplayName(user)}
                      </span>
                      <svg className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${userMenuOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </button>
                    {userMenuOpen && (
                      <div className="absolute right-0 mt-1 w-48 bg-white rounded-xl shadow-premium border border-slate-200 py-2 z-[100] animate-fade-in-up">
                      {user.role === 'SUPER_ADMIN' && (
                        <Link href="/dashboard/super-admin" className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                          Super Admin Dashboard
                        </Link>
                      )}
                      {user.role === 'SUPER_ADMIN' && (
                        <Link href="/dashboard/super-admin/waitlist" className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                          Waitlist
                        </Link>
                      )}
                      {user.role === 'SUPER_ADMIN' && (
                        <Link href="/dashboard/super-admin/product-categories" className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                          Product Categories
                        </Link>
                      )}
                      {user.role === 'SUPER_ADMIN' && (
                        <Link href="/dashboard/super-admin/homepage" className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                          Homepage Sections
                        </Link>
                      )}
                      {user.role === 'ADMIN' && (
                        <Link href="/dashboard/admin" className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                          Admin Dashboard
                        </Link>
                      )}
                      {user.role === 'INFLUENCER' && (
                        <Link href="/dashboard/influencer" className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                          My Dashboard
                        </Link>
                      )}
                      {user.role === 'VENDOR' && (
                        <Link href="/dashboard/vendor" className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                          Vendor Dashboard
                        </Link>
                      )}
                      {user.role === 'CUSTOMER' && (
                        <Link href="/dashboard/customer" className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                          My Account
                        </Link>
                      )}
                      {getReturnsNavItems(user.role, returnsFlowEnabled).map((item) => (
                        <Link key={item.href} href={item.href} className="block px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                          {item.label}
                        </Link>
                      ))}
                      <div className="border-t border-slate-100 my-2"></div>
                      <button
                        onClick={handleLogout}
                        className="w-full text-left px-4 py-2 text-sm text-rose-600 hover:bg-rose-50 transition-colors"
                      >
                        Sign Out
                      </button>
                    </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <Link href="/login">
                    <Button variant="ghost" size="sm">
                      Sign In
                    </Button>
                  </Link>
                  <Link href="/register">
                    <Button size="sm">
                      Get Started
                    </Button>
                  </Link>
                </>
              )}
            </div>
          </div>

          {/* Mobile: Search Icon + Hamburger */}
          <div className="lg:hidden flex items-center gap-1">
            {/* Mobile Search Toggle */}
            <button
              onClick={() => {
                setMobileSearchOpen(!mobileSearchOpen)
                setMobileMenuOpen(false)
              }}
              className="p-2 rounded-xl hover:bg-slate-100 transition-colors"
              aria-label="Toggle search"
            >
              <svg className="w-5 h-5 text-slate-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
            </button>

            {/* Mobile Menu Button */}
            <button
              onClick={() => {
                setMobileMenuOpen(!mobileMenuOpen)
                setMobileSearchOpen(false)
              }}
              className="p-2 rounded-xl hover:bg-slate-100 transition-colors"
              aria-label="Toggle menu"
            >
              <svg className="w-5 h-5 text-slate-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                {mobileMenuOpen ? (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                )}
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Search Bar (expandable) */}
      <div className={`lg:hidden transition-all duration-300 ease-in-out ${
        mobileSearchOpen ? 'max-h-80 opacity-100' : 'max-h-0 opacity-0'
      }`}>
        <div className="px-4 pb-3 pt-1 border-b border-slate-200 bg-white">
          <SearchDropdown onNavigate={closeMobileSearch} />
        </div>
      </div>

      {/* Mobile Menu */}
      <div className={`lg:hidden overflow-hidden transition-all duration-300 ease-in-out relative ${
        mobileMenuOpen ? 'max-h-[calc(100dvh-8rem)] overscroll-contain opacity-100 z-50' : 'max-h-0 opacity-0'
      }`}>
          <div className="px-4 py-4 space-y-1 border-t border-slate-200 bg-white max-h-[calc(100dvh-8rem)] overscroll-contain pb-28 overflow-y-auto overflow-x-hidden" style={{ WebkitOverflowScrolling: 'touch', paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 6rem)' }}>
           <button
             onClick={() => navigateAndCloseMobileMenu('/')}
             className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
           >
             Home
           </button>
           <button
             onClick={() => navigateAndCloseMobileMenu('/marketplace')}
             className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
           >
             Marketplace
           </button>
           <button
             onClick={() => navigateAndCloseMobileMenu('/about')}
             className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
           >
             About
           </button>
           <button
             onClick={() => navigateAndCloseMobileMenu('/contact')}
             className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
           >
             Contact
           </button>
           <button
             onClick={() => navigateAndCloseMobileMenu('/help')}
             className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
           >
             Support
           </button>
           <button
             onClick={() => navigateAndCloseMobileMenu('/app-waitlist')}
             className="w-full block px-4 py-3 rounded-xl text-dhream-orange font-semibold hover:bg-orange-50 transition-colors text-left"
           >
             Get the App
           </button>
            {user && user.role !== 'INFLUENCER' && (
               <>
                 <button
                   onClick={() => navigateAndCloseMobileMenu('/cart')}
                  className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 010 4m0-2a2 2 0 01-2 2m2 2v1a2 2 0 002 2h2" />
                    </svg>
                    Cart
                    {cartTotalQuantity > 0 && (
                      <span className="ml-auto bg-rose-500 text-white text-xs font-bold px-2 py-0.5 rounded-full animate-scale-in">
                        {cartTotalQuantity > 99 ? '99+' : cartTotalQuantity}
                      </span>
                    )}
                  </span>
                </button>
                <button
                  onClick={() => navigateAndCloseMobileMenu('/dashboard/customer/wishlist')}
                  className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <FiHeart className="w-5 h-5" />
                    Wishlist
                    {wishlistCount > 0 && (
                      <span className="ml-auto bg-pink-500 text-white text-xs font-bold px-2 py-0.5 rounded-full animate-scale-in">
                        {wishlistCount > 99 ? '99+' : wishlistCount}
                      </span>
                    )}
                  </span>
                </button>
              </>
            )}
            <div className="border-t border-slate-200 my-2"></div>
           {user ? (
             <>
                <div className="px-4 py-2">
                  <p className="text-sm font-medium text-slate-700">Welcome, {getDisplayName(user)}</p>
                  <button
                    onClick={handleLogout}
                    className="text-xs text-rose-600 font-medium hover:text-rose-700"
                  >
                    Sign Out
                  </button>
                </div>
               {user.role === 'SUPER_ADMIN' && (
                 <button
                   onClick={() => navigateAndCloseMobileMenu('/dashboard/super-admin')}
                   className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
                 >
                   Super Admin Dashboard
                 </button>
               )}
               {user.role === 'SUPER_ADMIN' && (
                 <button
                   onClick={() => navigateAndCloseMobileMenu('/dashboard/super-admin/waitlist')}
                   className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
                 >
                   Waitlist
                 </button>
               )}
               {user.role === 'SUPER_ADMIN' && (
                 <button
                   onClick={() => navigateAndCloseMobileMenu('/dashboard/super-admin/product-categories')}
                   className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
                 >
                   Product Categories
                 </button>
               )}
               {user.role === 'SUPER_ADMIN' && (
                 <button
                   onClick={() => navigateAndCloseMobileMenu('/dashboard/super-admin/homepage')}
                   className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
                 >
                   Homepage Sections
                 </button>
               )}
                {user.role === 'ADMIN' && (
                  <button
                    onClick={() => navigateAndCloseMobileMenu('/dashboard/admin')}
                    className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
                  >
                    Admin Dashboard
                  </button>
                )}
                {user.role === 'INFLUENCER' && (
                  <button
                    onClick={() => navigateAndCloseMobileMenu('/dashboard/influencer')}
                    className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
                  >
                    My Dashboard
                  </button>
                )}
                {user.role === 'VENDOR' && (
                 <button
                   onClick={() => navigateAndCloseMobileMenu('/dashboard/vendor')}
                   className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
                 >
                   Vendor Dashboard
                 </button>
               )}
               {user.role === 'CUSTOMER' && (
                 <button
                   onClick={() => navigateAndCloseMobileMenu('/dashboard/customer')}
                   className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
                 >
                   My Account
                 </button>
               )}
               {getReturnsNavItems(user.role, returnsFlowEnabled).map((item) => (
                 <button
                   key={item.href}
                   onClick={() => navigateAndCloseMobileMenu(item.href)}
                   className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
                 >
                   {item.label}
                 </button>
               ))}
               <button
                 onClick={handleLogout}
                 className="w-full text-left px-4 py-3 rounded-xl text-rose-600 hover:bg-rose-50 transition-colors mt-2"
               >
                 Sign Out
               </button>
             </>
           ) : (
             <>
               <button
                 onClick={() => navigateAndCloseMobileMenu('/login')}
                 className="w-full block px-4 py-3 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors text-left"
               >
                 Sign In
               </button>
               <button
                 onClick={() => navigateAndCloseMobileMenu('/register')}
                 className="w-full block px-4 py-3 rounded-xl bg-deep-navy text-white text-center font-medium hover:bg-royal-blue transition-colors mt-2"
               >
                 Get Started
               </button>
             </>
           )}
         </div>
       </div>
    </nav>
  )
}
