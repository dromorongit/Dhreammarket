import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET, POST } from '@/app/api/vendor/services/availability-rules/route'
import { GET as getAvailabilityRules } from '@/app/api/vendor/services/availability-rules/route'

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  storeFindUnique: vi.fn(),
  serviceFindUnique: vi.fn(),
  availabilityRuleFindMany: vi.fn(),
  availabilityRuleCount: vi.fn(),
  availabilityRuleFindFirst: vi.fn(),
  availabilityRuleCreate: vi.fn(),
  availabilityRuleUpdate: vi.fn(),
  availabilityRuleDelete: vi.fn(),
  createAuditLog: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: mocks.verifyToken,
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    store: { findUnique: mocks.storeFindUnique },
    service: { findUnique: mocks.serviceFindUnique },
    availabilityRule: {
      findMany: mocks.availabilityRuleFindMany,
      count: mocks.availabilityRuleCount,
      findFirst: mocks.availabilityRuleFindFirst,
      create: mocks.availabilityRuleCreate,
      update: mocks.availabilityRuleUpdate,
      delete: mocks.availabilityRuleDelete,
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

function buildRequest(authHeader: string | null, url = 'http://localhost/api/vendor/services/availability-rules', cookie: string | null = 'token'): NextRequest {
  const headers = new Headers()
  if (authHeader) {
    headers.set('authorization', authHeader)
  }
  if (cookie !== null) {
    headers.set('cookie', `token=${cookie}`)
  }
  return new NextRequest(url, { headers })
}

describe('Availability Rules API', () => {
  beforeEach(() => {
    resetMocks()
    mocks.verifyToken.mockResolvedValue({ authenticated: true, ...mockPayload() })
    mocks.storeFindUnique.mockResolvedValue(mockStore())
    mocks.serviceFindUnique.mockResolvedValue(mockService())
  })

  describe('GET', () => {
    it('returns availability rules for a service', async () => {
      const rules = [
        { id: 'rule_1', serviceId: 'cjld2cjxh0000qzrmn831i7rn', dayOfWeek: 1, startTime: '09:00', endTime: '17:00', isActive: true },
        { id: 'rule_2', serviceId: 'cjld2cjxh0000qzrmn831i7rn', dayOfWeek: 3, startTime: '10:00', endTime: '16:00', isActive: true },
      ]
      mocks.availabilityRuleFindMany.mockResolvedValue(rules)
      mocks.availabilityRuleCount.mockResolvedValue(2)

      const request = buildRequest('Bearer token', 'http://localhost/api/vendor/services/availability-rules?serviceId=cjld2cjxh0000qzrmn831i7rn&page=1&limit=20')
      const response = await GET(request)
      const body = await response.json()

      expect(response.status).toBe(200)
      expect(body.rules).toHaveLength(2)
      expect(body.pagination.total).toBe(2)
    })

    it('returns 400 for invalid serviceId', async () => {
      const request = buildRequest('Bearer token', 'http://localhost/api/vendor/services/availability-rules?serviceId=invalid')
      const response = await GET(request)
      const body = await response.json()

      expect(response.status).toBe(400)
      expect(body.error).toBe('Invalid query parameters')
    })

    it('returns 401 when not authenticated', async () => {
      mocks.verifyToken.mockResolvedValue({ authenticated: false })
      const request = buildRequest(null, 'http://localhost/api/vendor/services/availability-rules?serviceId=cjld2cjxh0000qzrmn831i7rn', null)
      const response = await GET(request)
      expect(response.status).toBe(401)
    })

    it('returns 403 when user is not a vendor', async () => {
      mocks.verifyToken.mockResolvedValue({ authenticated: true, ...mockPayload({ role: 'CUSTOMER' }) })
      const request = buildRequest('Bearer token', 'http://localhost/api/vendor/services/availability-rules?serviceId=cjld2cjxh0000qzrmn831i7rn')
      const response = await GET(request)

      expect(response.status).toBe(403)
    })

    it('returns 404 when store not found', async () => {
      mocks.storeFindUnique.mockResolvedValue(null)
      const request = buildRequest('Bearer token', 'http://localhost/api/vendor/services/availability-rules?serviceId=cjld2cjxh0000qzrmn831i7rn')
      const response = await GET(request)

      expect(response.status).toBe(404)
    })

    it('returns 403 when service does not belong to store', async () => {
      mocks.serviceFindUnique.mockResolvedValue(mockService({ vendorId: 'other_store' }))
      const request = buildRequest('Bearer token', 'http://localhost/api/vendor/services/availability-rules?serviceId=cjld2cjxh0000qzrmn831i7rn')
      const response = await GET(request)

      expect(response.status).toBe(403)
    })
  })

  describe('POST', () => {
    it('creates an availability rule', async () => {
      const newRule = { id: 'new_rule', serviceId: 'cjld2cjxh0000qzrmn831i7rn', dayOfWeek: 1, startTime: '09:00', endTime: '17:00', isActive: true }
      mocks.availabilityRuleFindFirst.mockResolvedValue(null)
      mocks.availabilityRuleCreate.mockResolvedValue(newRule)

      const request = buildRequest('Bearer token')
      request.json = vi.fn().mockResolvedValue({
        serviceId: 'cjld2cjxh0000qzrmn831i7rn',
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '17:00',
      })

      const response = await POST(request)
      const body = await response.json()

      expect(response.status).toBe(201)
      expect(body.rule).toEqual(newRule)
      expect(mocks.createAuditLog).toHaveBeenCalled()
    })

    it('returns 400 for invalid time format', async () => {
      const request = buildRequest('Bearer token')
      request.json = vi.fn().mockResolvedValue({
        serviceId: 'cjld2cjxh0000qzrmn831i7rn',
        dayOfWeek: 1,
        startTime: '25:00', // Invalid format (hour out of range)
        endTime: '17:00',
      })

      const response = await POST(request)
      const body = await response.json()

      expect(response.status).toBe(400)
      expect(body.error).toBe('Invalid input')
    })

    it('returns 400 when startTime >= endTime', async () => {
      const request = buildRequest('Bearer token')
      request.json = vi.fn().mockResolvedValue({
        serviceId: 'cjld2cjxh0000qzrmn831i7rn',
        dayOfWeek: 1,
        startTime: '17:00',
        endTime: '09:00',
      })

      const response = await POST(request)
      const body = await response.json()

      expect(response.status).toBe(400)
      expect(body.error).toBe('Invalid input')
    })

    it('returns 409 when rule overlaps with existing', async () => {
      mocks.availabilityRuleFindFirst.mockResolvedValue({ id: 'existing_rule' })

      const request = buildRequest('Bearer token')
      request.json = vi.fn().mockResolvedValue({
        serviceId: 'cjld2cjxh0000qzrmn831i7rn',
        dayOfWeek: 1,
        startTime: '10:00',
        endTime: '15:00',
      })

      const response = await POST(request)
      const body = await response.json()

      expect(response.status).toBe(400)
      expect(body.error).toBe('Availability rule overlaps with an existing rule for this day')
    })

    it('returns 409 on unique constraint violation', async () => {
      const error = new Error('Unique constraint failed')
      error.message = 'P2002'
      mocks.availabilityRuleFindFirst.mockResolvedValue(null)
      mocks.availabilityRuleCreate.mockRejectedValue(error)

      const request = buildRequest('Bearer token')
      request.json = vi.fn().mockResolvedValue({
        serviceId: 'cjld2cjxh0000qzrmn831i7rn',
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '17:00',
      })

      const response = await POST(request)
      const body = await response.json()

      expect(response.status).toBe(409)
      expect(body.error).toBe('Availability rule already exists for this time slot')
    })
  })
})