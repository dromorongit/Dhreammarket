import { getPrisma } from '@/lib/prisma'
import { getDisputeWindowHours } from '@/lib/feature-flags'
import { getCommissionRate } from '@/lib/revenue'
import { decimalToNumber } from './types'

export interface PayoutEligibleBooking {
  id: string
  storeId: string
  vendorId: string
  totalAmount: number
  currency: string
  completedAt: Date | null
  onlinePaidPesewas: number
  refundedPesewas: number
  platformFeePesewas: number
  payoutPesewas: number
  payments: Array<{
    id: string
    status: string
    amount: number
    paystackRef: string | null
    refundedAmount: number
  }>
}

/**
 * A booking is payout-eligible when COMPLETED, the dispute window has passed,
 * there is no open dispute, and it was paid online. Offline payments never
 * count toward the payout.
 */
export async function getPayoutEligibleBookings(vendorId: string): Promise<PayoutEligibleBooking[]> {
  const windowHours = getDisputeWindowHours()
  const windowMs = windowHours * 60 * 60 * 1000
  const cutoff = new Date(Date.now() - windowMs)

  const bookings = await getPrisma().booking.findMany({
    where: {
      vendorId,
      status: 'COMPLETED',
      source: 'ONLINE',
      completedAt: { lte: cutoff },
      dispute: {
        none: {
          status: { in: ['OPEN', 'UNDER_REVIEW'] },
        },
      },
    },
    include: {
      payments: {
        select: {
          id: true,
          type: true,
          status: true,
          amount: true,
          currency: true,
          paystackRef: true,
          refundedAmount: true,
        },
      },
    },
  })

  const commissionRate = await getCommissionRate()

  const results: PayoutEligibleBooking[] = []
  for (const booking of bookings) {
    const onlinePaidPesewas = booking.payments.reduce((sum, p) => {
      if (p.status !== 'PAID' || !p.paystackRef) return sum
      return sum + Math.round(Number(p.amount) * 100)
    }, 0)

    const refundedPesewas = booking.payments.reduce((sum, p) => sum + Math.round(Number(p.refundedAmount ?? 0) * 100), 0)

    const netPesewas = onlinePaidPesewas - refundedPesewas
    const platformFeePesewas = Math.round(netPesewas * commissionRate)
    const payoutPesewas = netPesewas - platformFeePesewas

    results.push({
      id: booking.id,
      storeId: booking.storeId,
      vendorId: booking.vendorId,
      totalAmount: decimalToNumber(booking.totalAmount),
      currency: booking.currency,
      completedAt: booking.completedAt,
      onlinePaidPesewas,
      refundedPesewas,
      platformFeePesewas,
      payoutPesewas: Math.max(0, payoutPesewas),
      payments: booking.payments.map((p) => ({
        id: p.id,
        status: p.status,
        amount: decimalToNumber(p.amount),
        paystackRef: p.paystackRef,
        refundedAmount: decimalToNumber(p.refundedAmount),
      })),
    })
  }

  return results
}

export function pesewasToGhsDisplay(pesewas: number): number {
  return pesewas / 100
}
