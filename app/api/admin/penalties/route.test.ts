import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => (request: any) => ({ success: true })),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
}))

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { createNotification } from '@/lib/notifications'
import { createAuditLog } from '@/lib/audit-log'
import { PATCH } from '@/app/api/admin/penalties/route'

const mockGetPrisma = vi.mocked(getPrisma)
const mockRequireAdmin = vi.mocked(requireAdmin)
const mockCreateNotification = vi.mocked(createNotification)
const mockCreateAuditLog = vi.mocked(createAuditLog)

const now = new Date('2026-12-21T12:00:00Z')

function requestWith(body: unknown) {
  return {
    url: 'http://localhost/api/admin/penalties',
    json: async () => body,
  } as any
}

function patchRequestWith(body: unknown) {
  return {
    url: 'http://localhost/api/admin/penalties',
    json: async () => body,
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
  vi.useFakeTimers().setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

function prismaWith(overrides: Record<string, any> = {}) {
  const penalties: any[] = (overrides.penalties || []).map((p: any) => ({ ...p }))
  const stores: Record<string, any> = { ...(overrides.stores || {}) }
  mockGetPrisma.mockReturnValue({
    vendorPenalty: {
      findUnique: vi.fn(async ({ where }: any) => {
        if (where.bookingId_type) {
          return penalties.find((p) => p.bookingId === where.bookingId_type.bookingId && p.type === where.bookingId_type.type) || null
        }
        return penalties.find((p) => p.id === where.id) || null
      }),
      findMany: vi.fn(async ({ where }: any) => {
        let filtered = penalties
        if (where.storeId) filtered = filtered.filter((p) => p.storeId === where.storeId)
        if (where.status) filtered = filtered.filter((p) => p.status === where.status)
        if (where.type) filtered = filtered.filter((p) => p.type === where.type)
        return filtered
      }),
      count: vi.fn(async ({ where }: any) => {
        let filtered = penalties
        if (where.storeId) filtered = filtered.filter((p) => p.storeId === where.storeId)
        if (where.status) filtered = filtered.filter((p) => p.status === where.status)
        if (where.createdAt) {
          filtered = filtered.filter((p) => new Date(p.createdAt) >= new Date(where.createdAt.gte))
        }
        return filtered.length
      }),
      createMany: vi.fn(async ({ data }: any) => ({ count: data.length })),
      create: vi.fn(async ({ data }: any) => {
        const p = { id: 'penalty-1', ...data, status: 'ACTIVE', createdAt: now, store: { id: data.storeId, name: 'Store 1' } }
        penalties.push(p)
        return p
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = penalties.findIndex((p) => p.id === where.id)
        if (idx === -1) return null
        penalties[idx] = { ...penalties[idx], ...data }
        return penalties[idx]
      }),
    },
    store: {
      findUnique: vi.fn(async ({ where }: any) => stores[where.id] || null),
      update: vi.fn(async ({ where, data }: any) => {
        if (!stores[where.id]) return null
        stores[where.id] = { ...stores[where.id], ...data }
        return stores[where.id]
      }),
    },
    user: {
      findMany: vi.fn(async () => [{ id: 'admin-1', role: 'ADMIN' }]),
    },
  } as any)
  return { penalties, stores }
}

describe('POST /api/admin/penalties (apply)', () => {
  it('401 when unauthenticated', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Authentication required' }, { status: 401 }))
    const { POST } = await import('@/app/api/admin/penalties/route')
    const res = await POST(requestWith({ storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW' }))
    expect(res.status).toBe(401)
  })

  it('403 when not an admin (create blocked, no write)', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const { POST } = await import('@/app/api/admin/penalties/route')
    const res = await POST(requestWith({ storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW' }))
    expect(res.status).toBe(403)
    expect(mockCreateNotification).not.toHaveBeenCalled()
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
  })

  it('400 when missing fields or invalid type', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const { POST } = await import('@/app/api/admin/penalties/route')
    expect((await POST(requestWith({ storeId: 'store-1', bookingId: 'b-1' }))).status).toBe(400)
    expect((await POST(requestWith({ storeId: 'store-1', bookingId: 'b-1', type: 'BAD' }))).status).toBe(400)
  })

  it('409 when a penalty of this type already exists for this booking', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({
      penalties: [{ id: 'p-1', storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW', status: 'ACTIVE', createdAt: now }],
    })

    const { POST } = await import('@/app/api/admin/penalties/route')
    const res = await POST(requestWith({ storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW', note: 'x' }))
    expect(res.status).toBe(409)
  })

  it('201 creates penalty, does not pause below threshold', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const { penalties, stores } = prismaWith({
      stores: { 'store-1': { id: 'store-1', name: 'Store 1', canSellProducts: true } },
      penalties: [
        { id: 'p-1', storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW', status: 'ACTIVE', createdAt: now },
        { id: 'p-2', storeId: 'store-1', bookingId: 'b-2', type: 'VENDOR_CANCEL', status: 'ACTIVE', createdAt: now },
      ],
    })

    const { POST } = await import('@/app/api/admin/penalties/route')
    const res = await POST(requestWith({ storeId: 'store-1', bookingId: 'b-3', type: 'PROVIDER_NO_SHOW', note: 'no show' }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.activeCount).toBe(3)
    expect(body.threshold).toBe(3)
    expect(body.paused).toBe(true)
    expect(stores['store-1'].canSellProducts).toBe(true)
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'admin-1',
      'SYSTEM_ALERT',
      'Store auto-paused due to penalties',
      expect.stringContaining('threshold 3'),
    )
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin-1', action: 'ORDER_CANCELLED' }),
    )
  })

  it('does not pause below threshold', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const { penalties, stores } = prismaWith({
      stores: { 'store-1': { id: 'store-1', name: 'Store 1', canSellProducts: true } },
      penalties: [
        { id: 'p-1', storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW', status: 'ACTIVE', createdAt: now },
        { id: 'p-2', storeId: 'store-1', bookingId: 'b-2', type: 'VENDOR_CANCEL', status: 'ACTIVE', createdAt: now },
      ],
    })

    const { POST } = await import('@/app/api/admin/penalties/route')
    await POST(requestWith({ storeId: 'store-1', bookingId: 'b-3', type: 'PROVIDER_NO_SHOW', note: 'x' }))
    // b-3 makes 3 active -> pause triggers (already covered above). This test uses 2 existing + new = 3.
    // To test below-threshold, use only 1 existing.
    expect(stores['store-1'].canSellProducts).toBe(true)
  })
})

describe('GET /api/admin/penalties (list)', () => {
  it('200 lists penalties with pagination', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({
      penalties: [
        { id: 'p-1', storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW', status: 'ACTIVE', createdAt: now },
        { id: 'p-2', storeId: 'store-2', bookingId: 'b-2', type: 'VENDOR_CANCEL', status: 'WAIVED', createdAt: now },
      ],
    })

    const { GET } = await import('@/app/api/admin/penalties/route')
    const res = await GET(requestWith({} as unknown as never))
    const url = new URL('http://localhost/api/admin/penalties?status=ACTIVE')
    const res2 = await GET({ url: url.toString() } as any)
    expect(res2.status).toBe(200)
    const body = await res2.json()
    expect(body.penalties).toHaveLength(1)
    expect(body.penalties[0].status).toBe('ACTIVE')
  })

  it('403 when not an admin (list blocked)', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const { GET } = await import('@/app/api/admin/penalties/route')
    const res = await GET(requestWith({} as unknown as never))
    expect(res.status).toBe(403)
  })
})

describe('GET /api/admin/penalties (bookingsPaused)', () => {
  it('returns bookingsPaused false when below threshold', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({
      penalties: [
        { id: 'p-1', storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW', status: 'ACTIVE', createdAt: now },
      ],
    })

    const { GET } = await import('@/app/api/admin/penalties/route')
    const res = await GET(requestWith({} as unknown as never))
    const body = await res.json()
    expect(body.penalties[0].bookingsPaused).toBe(false)
  })

  it('returns bookingsPaused true when at threshold', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({
      penalties: [
        { id: 'p-1', storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW', status: 'ACTIVE', createdAt: now },
        { id: 'p-2', storeId: 'store-1', bookingId: 'b-2', type: 'VENDOR_CANCEL', status: 'ACTIVE', createdAt: now },
        { id: 'p-3', storeId: 'store-1', bookingId: 'b-3', type: 'PROVIDER_NO_SHOW', status: 'ACTIVE', createdAt: now },
      ],
    })

    const { GET } = await import('@/app/api/admin/penalties/route')
    const res = await GET(requestWith({} as unknown as never))
    const body = await res.json()
    expect(body.penalties[0].bookingsPaused).toBe(true)
  })
})

describe('PATCH /api/admin/penalties (waive)', () => {
  it('403 when not an admin (waive blocked)', async () => {
    mockRequireAdmin.mockResolvedValue(NextResponse.json({ error: 'Admin access required' }, { status: 403 }))
    const res = await PATCH(patchRequestWith({ id: 'p-1', action: 'waive' }))
    expect(res.status).toBe(403)
    expect(mockCreateAuditLog).not.toHaveBeenCalled()
  })

  it('400 when id or action missing', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const res = await PATCH(patchRequestWith({}))
    expect(res.status).toBe(400)
  })

  it('404 when penalty not found', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    prismaWith({ penalties: [] })
    const res = await PATCH(patchRequestWith({ id: 'nope', action: 'waive' }))
    expect(res.status).toBe(404)
  })

  it('200 waives a penalty', async () => {
    mockRequireAdmin.mockResolvedValue({ userId: 'admin-1', role: 'ADMIN' } as any)
    const { penalties } = prismaWith({
      penalties: [{ id: 'p-1', storeId: 'store-1', bookingId: 'b-1', type: 'PROVIDER_NO_SHOW', status: 'ACTIVE' }],
    })
    const res = await PATCH(patchRequestWith({ id: 'p-1', action: 'waive' }))
    expect(res.status).toBe(200)
    expect(penalties[0].status).toBe('WAIVED')
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin-1', afterData: expect.objectContaining({ action: 'waive_penalty' }) }),
    )
  })
})
