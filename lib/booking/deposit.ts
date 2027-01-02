import { Prisma } from '@prisma/client'
import { getPrisma } from '@/lib/prisma'

export interface DepositCalculation {
  depositAmount: Prisma.Decimal
  balanceDue: Prisma.Decimal
  depositType: 'FIXED' | 'PERCENTAGE' | 'FULL' | 'NONE'
}

export async function calculateBookingDeposit(
  serviceId: string,
  totalAmount: Prisma.Decimal,
  quantity: number
): Promise<DepositCalculation> {
  const prisma = getPrisma()

  const service = await prisma.service.findUnique({
    where: { id: serviceId },
    select: {
      depositAmount: true,
      bookingMode: true,
      category: { select: { policy: { select: { depositPct: true } } } },
    },
  })

  if (!service) {
    return {
      depositAmount: totalAmount,
      balanceDue: new Prisma.Decimal(0),
      depositType: 'FULL',
    }
  }

  const { depositAmount: serviceDepositAmount, bookingMode, category } = service
  const policyDepositPct = category?.policy?.depositPct ?? 0

  let deposit: Prisma.Decimal

  if (serviceDepositAmount.gt(0)) {
    deposit = serviceDepositAmount.mul(quantity)
    if (deposit.gt(totalAmount)) {
      deposit = totalAmount
    }
    return {
      depositAmount: deposit,
      balanceDue: totalAmount.sub(deposit),
      depositType: 'FIXED',
    }
  }

  if (policyDepositPct > 0) {
    deposit = totalAmount.mul(policyDepositPct).div(100)
    return {
      depositAmount: deposit,
      balanceDue: totalAmount.sub(deposit),
      depositType: 'PERCENTAGE',
    }
  }

  if (bookingMode === 'REQUEST') {
    return {
      depositAmount: new Prisma.Decimal(0),
      balanceDue: totalAmount,
      depositType: 'NONE',
    }
  }

  return {
    depositAmount: totalAmount,
    balanceDue: new Prisma.Decimal(0),
    depositType: 'FULL',
  }
}

export function buildPolicySnapshot(
  service: {
    depositAmount: Prisma.Decimal
    bookingMode: string
    category?: { policy?: { depositPct: number } | null } | null
  },
  depositCalculation: DepositCalculation
): Record<string, any> {
  return {
    depositType: depositCalculation.depositType,
    depositAmount: depositCalculation.depositAmount.toString(),
    depositPct: service.category?.policy?.depositPct ?? 0,
    serviceDepositAmount: service.depositAmount.toString(),
    bookingMode: service.bookingMode,
    calculatedAt: new Date().toISOString(),
  }
}
