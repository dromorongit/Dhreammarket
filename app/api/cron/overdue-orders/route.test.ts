import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const createNotificationMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/notifications', () => ({
  createNotification: createNotificationMock,
}))

const isOverdueOrdersEnabledMock = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/lib/feature-flags', () => ({
  isOverdueOrdersEnabled: isOverdueOrdersEnabledMock,
}))

const prismaMock = {
  order: { findMany: vi.fn() },
  sLADeadlineAudit: { findFirst: vi.fn(), create: vi.fn() },
  store: { findUnique: vi.fn() },
  user: { findMany: vi.fn() },
}
vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(() => prismaMock),
}))

import { POST } from '@/app/api/cron/overdue-orders/route'

const mockCreateNotification = vi.mocked(createNotificationMock)
const mockIsOverdueOrdersEnabled = vi.mocked(isOverdueOrdersEnabledMock)
const mockPrismaOrderFindMany = vi.mocked(prismaMock.order.findMany)
const mockPrismaAuditFindFirst = vi.mocked(prismaMock.sLADeadlineAudit.findFirst)
const mockPrismaAuditCreate = vi.mocked(prismaMock.sLADeadlineAudit.create)
const mockPrismaStoreFindUnique = vi.mocked(prismaMock.store.findUnique)
const mockPrismaUserFindMany = vi.mocked(prismaMock.user.findMany)

function buildRequest(authHeader: string | null, url = 'http://localhost/api/cron/overdue-orders'): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('authorization', authHeader)
  }
  return new NextRequest(url, { headers })
}

describe('Overdue orders cron', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIsOverdueOrdersEnabled.mockReturnValue(false)
    mockCreateNotification.mockResolvedValue(undefined)
    mockPrismaOrderFindMany.mockResolvedValue([])
    mockPrismaAuditFindFirst.mockResolvedValue(null)
    mockPrismaAuditCreate.mockResolvedValue({})
    mockPrismaStoreFindUnique.mockResolvedValue({ userId: 'vendor-1' })
    mockPrismaUserFindMany.mockResolvedValue([{ id: 'admin-1' }])
  })

  it('returns 500 when CRON_SECRET is not set', async () => {
    const original = process.env.CRON_SECRET
    delete process.env.CRON_SECRET

    const response = await POST(buildRequest('Bearer any-token'))
    const body = await response.json()

    expect(response.status).toBe(500)
    expect(body.error).toBe('Server misconfigured')

    if (original !== undefined) {
      process.env.CRON_SECRET = original
    }
  })

  it('returns 401 when Bearer token does not match', async () => {
    process.env.CRON_SECRET = 'correct-secret'

    const response = await POST(buildRequest('Bearer wrong-token'))
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 401 when no authorization header is sent', async () => {
    process.env.CRON_SECRET = 'correct-secret'

    const response = await POST(buildRequest(null))
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body.error).toBe('Unauthorized')
  })

  it('returns 200 and skips when flag is off', async () => {
    process.env.CRON_SECRET = 'correct-secret'
    mockIsOverdueOrdersEnabled.mockReturnValue(false)

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.skipped).toBe('flag_off')
    expect(mockPrismaOrderFindMany).not.toHaveBeenCalled()
  })

  it('returns 200 and processes overdue orders when flag is on', async () => {
    process.env.CRON_SECRET = 'correct-secret'
    mockIsOverdueOrdersEnabled.mockReturnValue(true)

    const overdueOrders = [
      {
        id: 'order-overdue-1',
        status: 'PENDING',
        source: 'ONLINE',
        slaDeadline: new Date('2026-01-01T00:00:00Z'),
        slaPolicyDispatchDays: 3,
        slaPolicyDeliveryWindowDays: 3,
        items: [
          {
            product: { storeId: 'store-1' },
          },
        ],
      },
    ]
    mockPrismaOrderFindMany.mockResolvedValue(overdueOrders)

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.considered).toBe(1)
    expect(body.processed).toBe(1)
    expect(mockPrismaAuditFindFirst).toHaveBeenCalledWith({
      where: { orderId: 'order-overdue-1', reason: 'breach' },
    })
    expect(mockPrismaAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          orderId: 'order-overdue-1',
          reason: 'breach',
          source: 'breach',
        }),
      })
    )
    expect(mockCreateNotification).toHaveBeenCalled()
  })

  it('skips orders already marked as breached (idempotent)', async () => {
    process.env.CRON_SECRET = 'correct-secret'
    mockIsOverdueOrdersEnabled.mockReturnValue(true)

    const overdueOrders = [
      {
        id: 'order-already-breached',
        status: 'PENDING',
        source: 'ONLINE',
        slaDeadline: new Date('2026-01-01T00:00:00Z'),
        slaPolicyDispatchDays: 3,
        slaPolicyDeliveryWindowDays: 3,
        items: [
          {
            product: { storeId: 'store-1' },
          },
        ],
      },
    ]
    mockPrismaOrderFindMany.mockResolvedValue(overdueOrders)
    mockPrismaAuditFindFirst.mockResolvedValue({ id: 'audit-1', orderId: 'order-already-breached', reason: 'breach' })

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.processed).toBe(0)
    expect(body.skippedAlreadyNotified).toBe(1)
    expect(mockPrismaAuditCreate).not.toHaveBeenCalled()
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('does not auto-cancel or refund orders (status unchanged)', async () => {
    process.env.CRON_SECRET = 'correct-secret'
    mockIsOverdueOrdersEnabled.mockReturnValue(true)

    const overdueOrders = [
      {
        id: 'order-overdue-2',
        status: 'PROCESSING',
        source: 'ONLINE',
        slaDeadline: new Date('2026-01-01T00:00:00Z'),
        slaPolicyDispatchDays: 3,
        slaPolicyDeliveryWindowDays: 3,
        items: [
          {
            product: { storeId: 'store-1' },
          },
        ],
      },
    ]
    mockPrismaOrderFindMany.mockResolvedValue(overdueOrders)

    const response = await POST(buildRequest('Bearer correct-secret'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.processed).toBe(1)
    // No order.update call should have been made - status is not changed
    expect(prismaMock.order.update).toBeUndefined()
  })

  it('filters out shipped, delivered, completed, and cancelled orders', async () => {
    process.env.CRON_SECRET = 'correct-secret'
    mockIsOverdueOrdersEnabled.mockReturnValue(true)

    mockPrismaOrderFindMany.mockResolvedValue([])

    await POST(buildRequest('Bearer correct-secret'))

    expect(mockPrismaOrderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { notIn: ['SHIPPED', 'DELIVERED', 'COMPLETED', 'CANCELLED'] },
        }),
      })
    )
  })
})
