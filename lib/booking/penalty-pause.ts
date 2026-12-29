import { getPrisma } from '@/lib/prisma'
import { createNotification } from '@/lib/notifications'
import { logError } from '@/lib/logger'

const DEFAULT_PENALTY_THRESHOLD = 3
const DEFAULT_LOOKBACK_DAYS = 90

function getPenaltyThreshold(): number {
  const value = process.env.PENALTY_THRESHOLD
  if (value === undefined || value === null || value.trim() === '') return DEFAULT_PENALTY_THRESHOLD
  const parsed = Number(value.trim())
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_PENALTY_THRESHOLD
}

function getPenaltyLookbackDays(): number {
  const value = process.env.PENALTY_LOOKBACK_DAYS
  if (value === undefined || value === null || value.trim() === '') return DEFAULT_LOOKBACK_DAYS
  const parsed = Number(value.trim())
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_LOOKBACK_DAYS
}

export interface AutoPauseResult {
  paused: boolean
  activeCount: number
  threshold: number
}

export async function countActivePenaltiesInWindow(storeId: string): Promise<{ count: number; threshold: number }> {
  const threshold = getPenaltyThreshold()
  const lookbackDays = getPenaltyLookbackDays()
  const cutoff = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000)
  const count = await getPrisma().vendorPenalty.count({
    where: { storeId, status: 'ACTIVE', createdAt: { gte: cutoff } },
  })
  return { count, threshold }
}

export async function autoPauseStoreIfThresholdReached(storeId: string): Promise<AutoPauseResult> {
  const { count: activeCount, threshold } = await countActivePenaltiesInWindow(storeId)

  if (activeCount < threshold) {
    return { paused: false, activeCount, threshold }
  }

  const store = await getPrisma().store.findUnique({ where: { id: storeId }, select: { name: true } })
  await getPrisma().store.update({ where: { id: storeId }, data: { canSellProducts: false } })

  const admins = await getPrisma().user.findMany({
    where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
    select: { id: true },
  })
  for (const adminUser of admins) {
    await createNotification(
      adminUser.id,
      'SYSTEM_ALERT',
      'Store auto-paused due to penalties',
      `Store "${store?.name ?? storeId}" has reached ${activeCount} active penalties in the last ${getPenaltyLookbackDays()} days (threshold ${threshold}). New bookings are paused.`
    )
  }

  return { paused: true, activeCount, threshold }
}
