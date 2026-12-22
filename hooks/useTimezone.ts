'use client'

import { useMemo } from 'react'

export const BOOKING_TIMEZONE = 'Africa/Accra'

export function useTimezone() {
  const formatDate = useMemo(
    () =>
      (date: Date | string, options?: Intl.DateTimeFormatOptions): string => {
        const d = typeof date === 'string' ? new Date(date) : date
        return d.toLocaleDateString('en-GH', {
          timeZone: BOOKING_TIMEZONE,
          weekday: 'short',
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          ...options,
        })
      },
    []
  )

  const formatTime = useMemo(
    () =>
      (date: Date | string, options?: Intl.DateTimeFormatOptions): string => {
        const d = typeof date === 'string' ? new Date(date) : date
        return d.toLocaleTimeString('en-GH', {
          timeZone: BOOKING_TIMEZONE,
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
          ...options,
        })
      },
    []
  )

  const formatDateTime = useMemo(
    () =>
      (date: Date | string, options?: Intl.DateTimeFormatOptions): string => {
        const d = typeof date === 'string' ? new Date(date) : date
        return d.toLocaleString('en-GH', {
          timeZone: BOOKING_TIMEZONE,
          weekday: 'short',
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
          ...options,
        })
      },
    []
  )

  const formatRelative = useMemo(
    () =>
      (date: Date | string): string => {
        const d = typeof date === 'string' ? new Date(date) : date
        const now = new Date()
        const diffMs = d.getTime() - now.getTime()
        const diffHours = diffMs / (1000 * 60 * 60)
        const diffDays = diffHours / 24

        if (Math.abs(diffHours) < 1) {
          const diffMins = Math.round(diffMs / (1000 * 60))
          if (diffMins <= 0) return 'Just now'
          return `In ${diffMins} min`
        }

        if (diffHours > 0 && diffHours < 24) {
          return `In ${Math.round(diffHours)}h`
        }

        if (diffHours >= 24 && diffDays < 7) {
          return `In ${Math.round(diffDays)}d`
        }

        return formatDate(d)
      },
    [formatDate]
  )

  return {
    formatDate,
    formatTime,
    formatDateTime,
    formatRelative,
    timezone: BOOKING_TIMEZONE,
  }
}