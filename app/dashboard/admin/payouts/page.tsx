'use client'

import { useState } from 'react'
import { Button } from '@/components/Button'
import OrderPayouts from './OrderPayouts'
import BookingPayouts from './BookingPayouts'

export default function AdminPayoutsPage() {
  const [tab, setTab] = useState<'orders' | 'bookings'>('orders')

  return (
    <div className="min-h-screen bg-slate-50 py-8">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-8">
          <div>
            <h1 className="text-3xl font-bold text-deep-navy">Vendor Payouts</h1>
            <p className="text-slate-600 mt-1">
              {tab === 'orders'
                ? 'Manage vendor payouts and track payment status'
                : 'Preview eligible bookings, create payout batches, and mark batches paid'}
            </p>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-2 mb-6 border-b border-slate-200 pb-2">
          <Button
            variant={tab === 'orders' ? 'default' : 'outline'}
            onClick={() => setTab('orders')}
            className={tab === 'orders' ? 'text-deep-navy' : ''}
          >
            Orders
          </Button>
          <Button
            variant={tab === 'bookings' ? 'default' : 'outline'}
            onClick={() => setTab('bookings')}
            className={tab === 'bookings' ? 'text-deep-navy' : ''}
          >
            Bookings
          </Button>
        </div>

        {tab === 'orders' ? <OrderPayouts /> : <BookingPayouts />}
      </div>
    </div>
  )
}
