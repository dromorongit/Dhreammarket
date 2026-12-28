import { getPrisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { logError } from '@/lib/logger'

export const REFUND_CLAIM_TTL_MS = 10 * 60 * 1000

export interface RefundClaimIntent {
  outcome: string
  amount?: number
  amountDueGhs?: number
  percent?: number
  targetRefundPesewas?: number
  reason?: string
  notes?: string
  claimToken: string
  claimedAt: string
}

export interface RefundClaimRefund {
  paymentId: string
  amountPesewas: number
  online: boolean
  success: boolean
  error?: string
}

export interface RefundClaimProgress {
  refunds: RefundClaimRefund[]
  refundLeft: number
  complete: boolean
}

export interface StoredRefundClaim {
  id: string
  bookingId: string
  claimToken: string | null
  claimedAt: Date | null
  intent: Prisma.JsonValue | null
  progress: Prisma.JsonValue | null
}

function isClaimExpired(claimedAt: Date | null): boolean {
  if (!claimedAt) return true
  const ms = claimedAt.getTime()
  return !Number.isFinite(ms) || Date.now() - ms > REFUND_CLAIM_TTL_MS
}

export async function getRefundClaim(
  bookingId: string,
): Promise<StoredRefundClaim | null> {
  try {
    const claim = await getPrisma().bookingRefundClaim.findUnique({
      where: { bookingId },
    })
    if (!claim) return null
    return {
      id: claim.id,
      bookingId: claim.bookingId,
      claimToken: claim.claimToken ?? null,
      claimedAt: claim.claimedAt ?? null,
      intent: claim.intent,
      progress: claim.progress,
    }
  } catch (error: unknown) {
    logError('getRefundClaim failed', error)
    return null
  }
}

export async function claimRefundBooking(
  bookingId: string,
  intent: RefundClaimIntent,
): Promise<{
  claimed: boolean
  claimToken: string
  existingProgress: RefundClaimProgress | null
}> {
  const claimToken = intent.claimToken
  const claimedAt = new Date()

  try {
    await getPrisma().bookingRefundClaim.create({
      data: {
        bookingId,
        claimToken,
        claimedAt,
        intent: intent as unknown as Prisma.InputJsonValue,
        progress: {} as unknown as Prisma.InputJsonValue,
      },
    })
    return { claimed: true, claimToken, existingProgress: null }
  } catch {
    // A claim row already exists for this booking.
  }

  const existing = await getPrisma().bookingRefundClaim.findUnique({
    where: { bookingId },
  })
  if (!existing) {
    return claimRefundBooking(bookingId, intent)
  }

  const existingProgress: RefundClaimProgress | null =
    existing.progress && typeof existing.progress === 'object'
      ? (existing.progress as unknown as RefundClaimProgress)
      : null

  if (existing.claimToken === claimToken) {
    return { claimed: true, claimToken, existingProgress }
  }

  if (existing.claimToken === null) {
    const result = await getPrisma().bookingRefundClaim.updateMany({
      where: { bookingId, claimToken: null },
      data: {
        claimToken,
        claimedAt,
        intent: intent as unknown as Prisma.InputJsonValue,
        progress: {} as unknown as Prisma.InputJsonValue,
      },
    })
    if (result.count === 1) {
      return { claimed: true, claimToken, existingProgress: null }
    }
    return { claimed: false, claimToken: existing.claimToken ?? '', existingProgress }
  }

  if (isClaimExpired(existing.claimedAt)) {
    const previousToken = existing.claimToken
    const result = await getPrisma().bookingRefundClaim.updateMany({
      where: { bookingId, claimToken: previousToken },
      data: {
        claimToken,
        claimedAt,
        intent: intent as unknown as Prisma.InputJsonValue,
        progress: {} as unknown as Prisma.InputJsonValue,
      },
    })
    if (result.count === 1) {
      return { claimed: true, claimToken, existingProgress: null }
    }
    return { claimed: false, claimToken: existing.claimToken ?? '', existingProgress }
  }

  return { claimed: false, claimToken: existing.claimToken ?? '', existingProgress }
}

export async function updateRefundClaimProgress(
  bookingId: string,
  progress: RefundClaimProgress,
): Promise<void> {
  await getPrisma().bookingRefundClaim.update({
    where: { bookingId },
    data: {
      progress: progress as unknown as Prisma.InputJsonValue,
      updatedAt: new Date(),
    },
  }).catch((error: unknown) => {
    logError('updateRefundClaimProgress failed', error)
  })
}

export async function releaseRefundClaim(bookingId: string): Promise<void> {
  await getPrisma().bookingRefundClaim.update({
    where: { bookingId },
    data: {
      claimToken: null,
      claimedAt: null,
      updatedAt: new Date(),
    },
  }).catch((error: unknown) => {
    logError('releaseRefundClaim failed', error)
  })
}

export async function clearRefundClaim(bookingId: string): Promise<void> {
  await getPrisma().bookingRefundClaim.delete({
    where: { bookingId },
  }).catch((error: unknown) => {
    logError('clearRefundClaim failed', error)
  })
}

export function emptyProgress(targetRefundPesewas: number): RefundClaimProgress {
  return {
    refunds: [],
    refundLeft: targetRefundPesewas,
    complete: false,
  }
}

/**
 * True when the stored claim progress shows money was already sent for at
 * least one refund (a Paystack/offline refund succeeded). A claim row that
 * only records intent, or whose refunds all failed, has not sent money.
 */
export function refundMoneySent(progress: Prisma.JsonValue | null): boolean {
  if (!progress || typeof progress !== 'object' || Array.isArray(progress)) {
    return false
  }
  const p = progress as unknown as RefundClaimProgress
  return (
    Array.isArray(p.refunds) &&
    p.refunds.some(
      (refund) => refund && typeof refund === 'object' && (refund as { success?: unknown }).success === true,
    )
  )
}

/**
 * True when a new refund request describes a different outcome, amount or
 * percent than the intent already stored on the claim row. Amounts are
 * compared as pesewas numbers; missing on both sides is not a change.
 */
export function refundIntentChanged(
  storedIntent: Prisma.JsonValue | null,
  next: { outcome?: string | null; amount?: number | null; percent?: number | null },
): boolean {
  if (!storedIntent || typeof storedIntent !== 'object' || Array.isArray(storedIntent)) {
    return true
  }
  const stored = storedIntent as unknown as { outcome?: unknown; amount?: unknown; percent?: unknown }
  const asPesewas = (value: unknown): number | null =>
    value === undefined || value === null ? null : Number(value)
  const storedAmount = asPesewas(stored.amount)
  const nextAmount = asPesewas(next.amount)
  if ((storedAmount === null) !== (nextAmount === null)) {
    return true
  }
  if (storedAmount !== null && nextAmount !== null && storedAmount !== nextAmount) {
    return true
  }
  if (stored.outcome !== next.outcome) {
    return true
  }
  if (stored.percent !== next.percent) {
    return true
  }
  return false
}
