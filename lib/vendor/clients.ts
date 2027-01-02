import { Prisma } from '@prisma/client'
import { decimalToNumber } from '@/lib/booking/types'
import { normalizeGhanaPhoneNumber } from '@/lib/phone'

export interface ClientBooking {
  id: string
  status: string
  totalAmount: number | Prisma.Decimal
  startAt: Date | string
  endAt: Date | string | null
  confirmedAt: Date | string | null
  completedAt: Date | string | null
  noShowAt: Date | string | null
  cancelledAt: Date | string | null
  source: string
  currency: string
  guestName: string | null
  guestPhone: string | null
  customer: {
    id: string
    profile: { firstName?: string | null; lastName?: string | null; phone?: string | null } | null
  } | null
  service: { id: string; title: string; slug: string } | null
  payments: Array<{
    id: string
    amount: number | Prisma.Decimal
    status: string
    method: string | null
    reference: string
    paidAt: Date | string | null
  }>
}

export interface ClientSummary {
  id: string
  name: string
  phone: string
  rawPhone: string | null
  visits: number
  lastVisit: string | null
  totalSpent: number
  noShows: number
}

/**
 * Derive a stable client key from a booking. Registered customers are keyed by
 * their customer id; guests (and customers sharing a phone with a guest) are
 * keyed by their normalized phone so bookings from the same phone are grouped
 * together regardless of whether the customer record exists.
 */
export function bookingClientKey(booking: ClientBooking): string {
  const rawPhone = booking.customer?.profile?.phone ?? booking.guestPhone ?? null
  const normalized = rawPhone ? normalizeGhanaPhoneNumber(rawPhone) : null
  if (normalized) return normalized
  if (booking.customer) return `customer:${booking.customer.id}`
  return `booking:${booking.id}`
}

export function clientName(booking: ClientBooking): string {
  if (booking.customer?.profile) {
    const name = [
      booking.customer.profile.firstName ?? '',
      booking.customer.profile.lastName ?? '',
    ]
      .filter(Boolean)
      .join(' ')
      .trim()
    if (name) return name
  }
  return booking.guestName || 'Client'
}

export function bookingPhoneDisplay(booking: ClientBooking): string {
  const rawPhone = booking.customer?.profile?.phone ?? booking.guestPhone ?? null
  const normalized = rawPhone ? normalizeGhanaPhoneNumber(rawPhone) : null
  return normalized ?? rawPhone ?? ''
}

/**
 * Aggregate bookings into client summaries. Guests are matched by normalized
 * phone so repeat walk-in/WhatsApp clients appear as one client. The summary
 * `id` is the stable client key (normalized phone, `customer:<id>`, or
 * `booking:<id>`).
 */
export function aggregateClients(bookings: ClientBooking[]): ClientSummary[] {
  const map = new Map<
    string,
    {
      name: string
      phone: string
      rawPhone: string | null
      visits: number
      lastVisit: Date | null
      totalSpent: number
      noShows: number
    }
  >()

  for (const b of bookings) {
    const key = bookingClientKey(b)
    const rawPhone = b.customer?.profile?.phone ?? b.guestPhone ?? null
    const normalized = rawPhone ? normalizeGhanaPhoneNumber(rawPhone) : null
    const phoneDisplay = normalized ?? rawPhone ?? ''
    const start = b.startAt ? new Date(b.startAt) : null
    const spent = b.status === 'COMPLETED' ? decimalToNumber(b.totalAmount) : 0

    const existing = map.get(key)
    if (existing) {
      existing.visits += 1
      existing.noShows += b.status === 'NO_SHOW' ? 1 : 0
      existing.totalSpent += spent
      if (start && (!existing.lastVisit || start > new Date(existing.lastVisit))) {
        existing.lastVisit = start
      }
    } else {
      map.set(key, {
        name: clientName(b),
        phone: phoneDisplay,
        rawPhone,
        visits: 1,
        lastVisit: start,
        totalSpent: spent,
        noShows: b.status === 'NO_SHOW' ? 1 : 0,
      })
    }
  }

  return Array.from(map.entries()).map(([id, c]) => ({
    id,
    name: c.name,
    phone: c.phone,
    rawPhone: c.rawPhone,
    visits: c.visits,
    lastVisit: c.lastVisit ? c.lastVisit.toISOString() : null,
    totalSpent: Number(c.totalSpent.toFixed(2)),
    noShows: c.noShows,
  })).sort((a, b) => {
    const aTime = a.lastVisit ? new Date(a.lastVisit).getTime() : 0
    const bTime = b.lastVisit ? new Date(b.lastVisit).getTime() : 0
    return bTime - aTime
  })
}

export function findClient(bookings: ClientBooking[], clientId: string): {
  summary: ClientSummary | null
  bookings: ClientBooking[]
} | null {
  const matched = bookings.filter((b) => bookingClientKey(b) === clientId)
  if (matched.length === 0) return null
  const agg = aggregateClients(matched)
  return { summary: { ...agg[0], id: clientId }, bookings: matched }
}
