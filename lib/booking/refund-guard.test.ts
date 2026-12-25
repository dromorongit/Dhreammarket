import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Prisma } from '@prisma/client'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
import {
  claimRefundBooking,
  releaseRefundClaim,
  clearRefundClaim,
  updateRefundClaimProgress,
  emptyProgress,
  type RefundClaimProgress,
  type RefundClaimIntent,
} from '@/lib/booking/refund-guard'

const mockGetPrisma = vi.mocked(getPrisma)

const now = new Date('2026-12-25T10:00:00Z')

function mockClaimRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'claim-1',
    bookingId: 'booking-1',
    claimToken: 'token-1',
    claimedAt: now,
    intent: null,
    progress: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as any
}

function mockPrisma(claim: any | null, options: { createThrows?: boolean } = {}) {
  const updateMany = vi.fn(async () => ({ count: 1 }))
  const update = vi.fn(async () => ({}))
  const create = options.createThrows
    ? vi.fn(async () => {
        throw new Error('Unique constraint violation')
      })
    : vi.fn(async () => ({}))
  const del = vi.fn(async () => ({}))
  mockGetPrisma.mockReturnValue({
    bookingRefundClaim: {
      findUnique: vi.fn(async () => claim),
      updateMany,
      update,
      create,
      delete: del,
    },
  } as any)
  return { updateMany, update, create, delete: del }
}

beforeEach(() => {
  vi.useFakeTimers().setSystemTime(now)
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('claimRefundBooking', () => {
  it('claims a booking with no existing claim atomically', async () => {
    const { create } = mockPrisma(null)
    const intent: RefundClaimIntent = {
      outcome: 'REFUND',
      amount: 10000,
      claimToken: 'token-new',
      claimedAt: now.toISOString(),
    }

    const result = await claimRefundBooking('booking-1', intent)

    expect(result.claimed).toBe(true)
    expect(result.claimToken).toBe('token-new')
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ bookingId: 'booking-1', claimToken: 'token-new' }),
      })
    )
  })

  it('reuses an existing claim owned by the same token', async () => {
    const { create, updateMany } = mockPrisma(mockClaimRow({ claimToken: 'token-same' }), { createThrows: true })
    const intent: RefundClaimIntent = {
      outcome: 'REFUND',
      claimToken: 'token-same',
      claimedAt: now.toISOString(),
    }

    const result = await claimRefundBooking('booking-1', intent)

    expect(result.claimed).toBe(true)
    expect(create).toHaveBeenCalled()
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('claims a released claim (claimToken null)', async () => {
    const { updateMany } = mockPrisma(mockClaimRow({ claimToken: null }), { createThrows: true })
    const intent: RefundClaimIntent = {
      outcome: 'REFUND',
      claimToken: 'token-new',
      claimedAt: now.toISOString(),
    }

    const result = await claimRefundBooking('booking-1', intent)

    expect(result.claimed).toBe(true)
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { bookingId: 'booking-1', claimToken: null } })
    )
  })

  it('takes over an expired claim (CAS on claimToken)', async () => {
    const { updateMany } = mockPrisma(
      mockClaimRow({
        claimToken: 'token-old',
        claimedAt: new Date(now.getTime() - 11 * 60 * 1000),
      }),
      { createThrows: true }
    )
    const intent: RefundClaimIntent = {
      outcome: 'REFUND',
      claimToken: 'token-new',
      claimedAt: now.toISOString(),
    }

    const result = await claimRefundBooking('booking-1', intent)

    expect(result.claimed).toBe(true)
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { bookingId: 'booking-1', claimToken: 'token-old' },
      })
    )
  })

  it('rejects an unexpired claim held by another token', async () => {
    const { updateMany } = mockPrisma(
      mockClaimRow({ claimToken: 'token-old', claimedAt: now }),
      { createThrows: true }
    )
    const intent: RefundClaimIntent = {
      outcome: 'REFUND',
      claimToken: 'token-new',
      claimedAt: now.toISOString(),
    }

    const result = await claimRefundBooking('booking-1', intent)

    expect(result.claimed).toBe(false)
    expect(result.claimToken).toBe('token-old')
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('preserves existing progress on a resumed claim', async () => {
    const progress: RefundClaimProgress = {
      refunds: [{ paymentId: 'p-1', amountPesewas: 5000, online: true, success: true }],
      refundLeft: 5000,
      complete: false,
    }
    const { updateMany } = mockPrisma(
      mockClaimRow({ claimToken: 'token-same', progress }),
      { createThrows: true }
    )
    const intent: RefundClaimIntent = {
      outcome: 'REFUND',
      claimToken: 'token-same',
      claimedAt: now.toISOString(),
    }

    const result = await claimRefundBooking('booking-1', intent)

    expect(result.claimed).toBe(true)
    expect(result.existingProgress).toEqual(progress)
  })
})

describe('releaseRefundClaim', () => {
  it('clears claimToken and claimedAt but keeps intent', async () => {
    const { update } = mockPrisma(mockClaimRow())
    await releaseRefundClaim('booking-1')

    expect(update).toHaveBeenCalledWith({
      where: { bookingId: 'booking-1' },
      data: {
        claimToken: null,
        claimedAt: null,
        updatedAt: expect.any(Date),
      },
    })
  })
})

describe('clearRefundClaim', () => {
  it('deletes the claim row', async () => {
    const { delete: del } = mockPrisma(mockClaimRow())
    await clearRefundClaim('booking-1')

    expect(del).toHaveBeenCalledWith({ where: { bookingId: 'booking-1' } })
  })
})

describe('updateRefundClaimProgress', () => {
  it('stores progress JSON', async () => {
    const { update } = mockPrisma(mockClaimRow())
    const progress: RefundClaimProgress = {
      refunds: [],
      refundLeft: 10000,
      complete: false,
    }
    await updateRefundClaimProgress('booking-1', progress)

    expect(update).toHaveBeenCalledWith({
      where: { bookingId: 'booking-1' },
      data: {
        progress,
        updatedAt: expect.any(Date),
      },
    })
  })
})

describe('emptyProgress', () => {
  it('returns empty progress with target as refundLeft', () => {
    const p = emptyProgress(1000000)
    expect(p.refunds).toEqual([])
    expect(p.refundLeft).toBe(1000000)
    expect(p.complete).toBe(false)
  })
})
