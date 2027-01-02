import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET, POST } from '@/app/api/vendor/services/blocked-dates/route'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  storeFindUnique: vi.fn(),
  serviceFindUnique: vi.fn(),
  blockedDateFindMany: vi.fn(),
  blockedDateCount: vi.fn(),
  blockedDateFindFirst: vi.fn(),
  blockedDateCreate: vi.fn(),
  blockedDateUpdate: vi.fn(),
  blockedDateDelete: vi.fn(),
  bookingSlotFindMany: vi.fn(),
  bookingSlotUpdate: vi.fn(),
  createAuditLog: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    store: { findUnique: mocks.storeFindUnique },
    service: { findUnique: mocks.serviceFindUnique },
    blockedDate: {
      findMany: mocks.blockedDateFindMany,
      count: mocks.blockedDateCount,
      findFirst: mocks.blockedDateFindFirst,
      create: mocks.blockedDateCreate,
      update: mocks.blockedDateUpdate,
      delete: mocks.blockedDateDelete,
    },
    bookingSlot: {
      findMany: mocks.bookingSlotFindMany,
      update: mocks.bookingSlotUpdate,
    },
  }),
}))

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: mocks.createAuditLog,
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

function resetMocks() {
  vi.clearAllMocks()
}

function mockPayload(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'vendor_1',
    role: 'VENDOR',
    ...overrides,
  }
}

function mockStore(overrides: Record<string, unknown> = {}) {
  return {
    id: 'store_1',
    userId: 'vendor_1',
    ...overrides,
  }
}

function mockService(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cjld2cjxh0000qzrmn831i7rn',
    vendorId: 'store_1',
    ...overrides,
  }
}

function buildRequest(authHeader: string | null, url = 'http://localhost/api/vendor/services/blocked-dates', cookie: string | null = 'token'): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('authorization', authHeader)
  }
  if (cookie !== null) {
    headers.set('cookie', `token=${cookie}`)
  }
  return new NextRequest(url, { headers })
}

describe('Blocked Dates API', () => {
  beforeEach(() => {
    resetMocks()
    mocks.verifyToken.mockResolvedValue({ authenticated: true, ...mockPayload() })
    mocks.storeFindUnique.mockResolvedValue(mockStore())
    mocks.serviceFindUnique.mockResolvedValue(mockService())
    mocks.bookingSlotFindMany.mockResolvedValue([])
  })

  describe('GET', () => {
    it('returns blocked dates for a service', async () => {
      const dates = [
        { id: 'bd_1', serviceId: 'cjld2cjxh0000qzrmn831i7rn', date: new Date('2026-12-25'), reason: 'Christmas', isRecurring: true },
        { id: 'bd_2', serviceId: 'cjld2cjxh0000qzrmn831i7rn', date: new Date('2026-12-26'), reason: 'Boxing Day', isRecurring: false },
      ]
      mocks.blockedDateFindMany.mockResolvedValue(dates)
      mocks.blockedDateCount.mockResolvedValue(2)

      const request = buildRequest('Bearer token', 'http://localhost/api/vendor/services/blocked-dates?serviceId=cjld2cjxh0000qzrmn831i7rn&page=1&limit=20')
      const response = await GET(request)
      const body = await response.json()

      expect(response.status).toBe(200)
      expect(body.blockedDates).toHaveLength(2)
      expect(body.pagination.total).toBe(2)
    })

    it('filters by date range', async () => {
      mocks.blockedDateFindMany.mockResolvedValue([])
      mocks.blockedDateCount.mockResolvedValue(0)

      const request = buildRequest('Bearer token', 'http://localhost/api/vendor/services/blocked-dates?serviceId=cjld2cjxh0000qzrmn831i7rn&from=2026-12-01T00:00:00.000Z&to=2026-12-31T23:59:59.999Z')
      const response = await GET(request)

      expect(response.status).toBe(200)
      expect(mocks.blockedDateFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            serviceId: 'cjld2cjxh0000qzrmn831i7rn',
            date: expect.objectContaining({
              gte: new Date('2026-12-01T00:00:00.000Z'),
              lte: new Date('2026-12-31T23:59:59.999Z'),
            }),
          }),
        })
      )
    })

    it('returns 401 when not authenticated', async () => {
      mocks.verifyToken.mockResolvedValue({ authenticated: false })
      const request = buildRequest(null, 'http://localhost/api/vendor/services/blocked-dates?serviceId=cjld2cjxh0000qzrmn831i7rn', null)
      const response = await GET(request)
      expect(response.status).toBe(401)
    })
  })

  describe('POST', () => {
    it('creates a blocked date', async () => {
      const newDate = { id: 'new_bd', serviceId: 'cjld2cjxh0000qzrmn831i7rn', date: '2026-12-25T00:00:00.000Z', reason: 'Christmas', isRecurring: true }
      mocks.blockedDateFindFirst.mockResolvedValue(null)
      mocks.blockedDateCreate.mockResolvedValue(newDate)

      const request = buildRequest('Bearer token')
      request.json = vi.fn().mockResolvedValue({
        serviceId: 'cjld2cjxh0000qzrmn831i7rn',
        date: '2026-12-25T00:00:00.000Z',
        reason: 'Christmas',
        isRecurring: true,
      })

      const response = await POST(request)
      const body = await response.json()

      expect(response.status).toBe(201)
      expect(body.blockedDate).toEqual(newDate)
      expect(mocks.createAuditLog).toHaveBeenCalled()
    })

    it('returns 409 when date already blocked', async () => {
      mocks.blockedDateFindFirst.mockResolvedValue({ id: 'existing_bd' })

      const request = buildRequest('Bearer token')
      request.json = vi.fn().mockResolvedValue({
        serviceId: 'cjld2cjxh0000qzrmn831i7rn',
        date: '2026-12-25T00:00:00.000Z',
      })

      const response = await POST(request)
      const body = await response.json()

      expect(response.status).toBe(409)
      expect(body.error).toBe('Date is already blocked for this service')
    })

    it('returns 400 for invalid date', async () => {
      const request = buildRequest('Bearer token')
      request.json = vi.fn().mockResolvedValue({
        serviceId: 'cjld2cjxh0000qzrmn831i7rn',
        date: 'invalid-date',
      })

      const response = await POST(request)
      const body = await response.json()

      expect(response.status).toBe(400)
      expect(body.error).toBe('Invalid input')
    })
  })
})