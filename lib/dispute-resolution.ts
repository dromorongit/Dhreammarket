export interface DisputePayment {
  id: string
  type: string
  status: string
  amount: number
  currency: string
  reference: string | null
  paystackRef: string | null
  refundedAmount: number
  unapplied?: boolean | null | undefined
  paidAt: string | null
}

export type DisputeOutcome = 'CUSTOMER' | 'VENDOR' | 'SPLIT'

export function toPesewas(amount: number): number {
  return Math.round(amount * 100)
}

export function pesewasToGhs(pesewas: number): number {
  return pesewas / 100
}

export function totalRemainingPesewas(payments: DisputePayment[]): number {
  return payments
    .filter((p) => p.status === 'PAID' && !p.unapplied)
    .reduce((sum, p) => sum + toPesewas(p.amount) - toPesewas(p.refundedAmount ?? 0), 0)
}

export function computePreview({
  outcome,
  amount,
  percent,
  totalRemainingPesewas: remaining,
}: {
  outcome: DisputeOutcome
  amount?: number
  percent?: number
  totalRemainingPesewas: number
}): { refundToCustomerPesewas: number; leftToVendorPesewas: number } {
  let refundToCustomerPesewas = 0

  if (outcome === 'CUSTOMER') {
    refundToCustomerPesewas = remaining
  } else if (outcome === 'SPLIT') {
    if (typeof percent === 'number') {
      refundToCustomerPesewas = Math.round((remaining * percent) / 100)
    } else if (typeof amount === 'number') {
      refundToCustomerPesewas = toPesewas(amount)
    }
    refundToCustomerPesewas = Math.min(Math.max(refundToCustomerPesewas, 0), remaining)
  }

  return {
    refundToCustomerPesewas,
    leftToVendorPesewas: remaining - refundToCustomerPesewas,
  }
}

export function createSubmitGuard() {
  let submitted = false
  return {
    trySubmit: () => {
      if (submitted) return false
      submitted = true
      return true
    },
    reset: () => {
      submitted = false
    },
  }
}
