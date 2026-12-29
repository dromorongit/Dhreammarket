import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  vendorPenaltyCount: vi.fn(),
  storeFindUnique: vi.fn(),
  storeUpdate: vi.fn(),
  userFindMany: vi.fn(),
  createNotification: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => ({
    vendorPenalty: { count: mocks.vendorPenaltyCount },
    store: { findUnique: mocks.storeFindUnique, update: mocks.storeUpdate },
    user: { findMany: mocks.userFindMany },
  })),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: mocks.createNotification,
}))

vi.mock('@/lib/logger', () => ({
  logError: mocks.logError,
  logInfo: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
import { createNotification } from '@/lib/notifications'
import { logError } from '@/lib/logger'
import { autoPauseStoreIfThresholdReached, countActivePenaltiesInWindow } from './penalty-pause'

const mockGetPrisma = vi.mocked(getPrisma)
const mockCreateNotification = vi.mocked(createNotification)
const mockLogError = vi.mocked(logError)

const now = new Date('2026-12-21T12:00:00Z')
const oldDate = new Date('2026-01-01T00:00:00Z')

function setupPenalties(penalties: any[]) {
  mockGetPrisma.mockReturnValue({
    vendorPenalty: {
      count: mocks.vendorPenaltyCount.mockImplementation(async ({ where }: any) => {
        let filtered = penalties
        if (where.storeId) filtered = filtered.filter((p) => p.storeId === where.storeId)
        if (where.status) filtered = filtered.filter((p) => p.status === where.status)
        if (where.createdAt?.gte) {
          filtered = filtered.filter((p) => new Date(p.createdAt) >= new Date(where.createdAt.gte))
        }
        return filtered.length
      }),
    },
    store: { findUnique: mocks.storeFindUnique, update: mocks.storeUpdate },
    user: { findMany: mocks.userFindMany },
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers().setSystemTime(now)
  mocks.storeFindUnique.mockResolvedValue({ id: 'store-1', name: 'Store 1' })
  mocks.userFindMany.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('autoPauseStoreIfThresholdReached', () => {
  it('does not pause below threshold', async () => {
    setupPenalties([
      { id: 'p-1', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-2', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
    ])

    const result = await autoPauseStoreIfThresholdReached('store-1')

    expect(result.paused).toBe(false)
    expect(result.activeCount).toBe(2)
    expect(result.threshold).toBe(3)
    expect(mockCreateNotification).not.toHaveBeenCalled()
    expect(mocks.storeUpdate).not.toHaveBeenCalled()
  })

  it('pauses at threshold', async () => {
    setupPenalties([
      { id: 'p-1', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-2', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-3', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
    ])

    const result = await autoPauseStoreIfThresholdReached('store-1')

    expect(result.paused).toBe(true)
    expect(result.activeCount).toBe(3)
    expect(result.threshold).toBe(3)
    expect(mocks.storeUpdate).toHaveBeenCalledWith({
      where: { id: 'store-1' },
      data: { canSellProducts: false },
    })
    expect(mockCreateNotification).toHaveBeenCalledTimes(2)
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'admin-1',
      'SYSTEM_ALERT',
      'Store auto-paused due to penalties',
      expect.stringContaining('threshold 3')
    )
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'admin-2',
      'SYSTEM_ALERT',
      'Store auto-paused due to penalties',
      expect.stringContaining('threshold 3')
    )
  })

  it('does not count waived penalties', async () => {
    setupPenalties([
      { id: 'p-1', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-2', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-3', storeId: 'store-1', status: 'WAIVED', createdAt: now },
    ])

    const result = await autoPauseStoreIfThresholdReached('store-1')

    expect(result.paused).toBe(false)
    expect(result.activeCount).toBe(2)
    expect(mockCreateNotification).not.toHaveBeenCalled()
    expect(mocks.storeUpdate).not.toHaveBeenCalled()
  })

  it('does not count penalties older than the window', async () => {
    setupPenalties([
      { id: 'p-1', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-2', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-3', storeId: 'store-1', status: 'ACTIVE', createdAt: oldDate },
    ])

    const result = await autoPauseStoreIfThresholdReached('store-1')

    expect(result.paused).toBe(false)
    expect(result.activeCount).toBe(2)
    expect(mockCreateNotification).not.toHaveBeenCalled()
    expect(mocks.storeUpdate).not.toHaveBeenCalled()
  })

  it('does not duplicate notifications', async () => {
    setupPenalties([
      { id: 'p-1', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-2', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-3', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
    ])

    await autoPauseStoreIfThresholdReached('store-1')

    expect(mockCreateNotification).toHaveBeenCalledTimes(2)
    const calls = mockCreateNotification.mock.calls
    expect(calls.filter((c) => c[0] === 'admin-1')).toHaveLength(1)
    expect(calls.filter((c) => c[0] === 'admin-2')).toHaveLength(1)
  })

  it('throws when pause fails', async () => {
    setupPenalties([
      { id: 'p-1', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-2', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
      { id: 'p-3', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
    ])
    mocks.storeUpdate.mockRejectedValue(new Error('db down'))

    await expect(autoPauseStoreIfThresholdReached('store-1')).rejects.toThrow('db down')
  })
})

describe('countActivePenaltiesInWindow', () => {
  it('returns count and threshold', async () => {
    setupPenalties([
      { id: 'p-1', storeId: 'store-1', status: 'ACTIVE', createdAt: now },
    ])

    const result = await countActivePenaltiesInWindow('store-1')

    expect(result.count).toBe(1)
    expect(result.threshold).toBe(3)
  })
})
