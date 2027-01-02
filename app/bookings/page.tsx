import { Metadata } from 'next'
import { getPrisma } from '@/lib/prisma'
import BookingsListClient from './bookings-list-client'

export const metadata: Metadata = {
  title: 'My Bookings - Dhream Market',
  description: 'View your upcoming and past service bookings on Dhream Market.',
}

export default async function BookingsPage() {
  return <BookingsListClient />
}
