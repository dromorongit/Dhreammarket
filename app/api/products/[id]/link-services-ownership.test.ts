import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const prismaMock = vi.hoisted(() => ({
  store: { findUnique: vi.fn() },
  productCategory: { findMany: vi.fn() },
  product: { findUnique: vi.fn(), update: vi.fn() },
  productCategoryAssignment: { deleteMany: vi.fn(), createMany: vi.fn() },
  service: { findMany: vi.fn() },
  productServiceLink: { deleteMany: vi.fn(), createMany: vi.fn() },
}))

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn(() => prismaMock) }))

const verifyTokenMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-middleware', () => ({ verifyToken: verifyTokenMock }))

const isVendorOnboardedMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/onboarding', () => ({ isVendorOnboarded: isVendorOnboardedMock }))

const createAuditLogMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/audit-log', () => ({ createAuditLog: createAuditLogMock }))

const invalidateSalesSummaryCacheMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/sales-summary-cache', () => ({ invalidateSalesSummaryCache: invalidateSalesSummaryCacheMock }))

const sanitizeMock = vi.hoisted(() => vi.fn((v: any) => v))
vi.mock('@/lib/sanitize', () => ({ sanitizeUserContent: sanitizeMock }))

import { PUT } from '@/app/api/products/[id]/route'

const VENDOR = { authenticated: true, userId: 'vendor_1', role: 'VENDOR', sessionId: 's' }

function buildRequest(body: unknown, withToken = false): NextRequest {
  return new NextRequest('http://localhost/api/products/product_1', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...(withToken ? { cookie: 'token=test-token' } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function mockAuth(authenticated = false) {
  verifyTokenMock.mockResolvedValue(
    authenticated ? VENDOR : { authenticated: false, reason: 'invalid' }
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mockAuth(false)
  isVendorOnboardedMock.mockResolvedValue(true)
  prismaMock.store.findUnique.mockResolvedValue({ id: 'store_1', userId: 'vendor_1' })
  prismaMock.productCategory.findMany.mockResolvedValue([{ id: 'cat_1' }])
  prismaMock.product.findUnique.mockResolvedValue({
    id: 'product_1',
    storeId: 'store_1',
    name: 'Product',
    price: 10,
    stock: 5,
    lowStockThreshold: 5,
    categoryId: 'cat_1',
    brandId: null,
    availabilityType: 'IN_STOCK',
  })
  prismaMock.product.update.mockResolvedValue({ id: 'product_1' })
  prismaMock.service.findMany.mockResolvedValue([])
  prismaMock.productServiceLink.deleteMany.mockResolvedValue({ count: 1 })
  prismaMock.productServiceLink.createMany.mockResolvedValue({ count: 0 })
})

describe('PUT /api/products/[id] productServiceLinks ownership', () => {
  it('links only same-store booking-enabled services; rejects others', async () => {
    mockAuth(true)
    prismaMock.service.findMany.mockResolvedValue([
      { id: 'svc_allowed', vendorId: 'store_1', bookingEnabled: true },
      { id: 'svc_not_enabled', vendorId: 'store_1', bookingEnabled: false },
      { id: 'svc_other_store', vendorId: 'store_2', bookingEnabled: true },
    ])

    const body = {
      name: 'Product',
      description: 'd',
      price: '10',
      stock: '5',
      categoryId: 'cat_1',
      productServiceLinks: [
        { serviceId: 'svc_allowed', label: 'Book installation', sortOrder: 0 },
        { serviceId: 'svc_not_enabled', label: 'x' },
        { serviceId: 'svc_other_store', label: 'x' },
        { serviceId: 'svc_missing', label: 'x' },
      ],
    }

    const res = await PUT(buildRequest(body, true), { params: { id: 'product_1' } })
    expect(res.status).toBe(200)

    const createCall = prismaMock.productServiceLink.createMany.mock.calls[0]?.[0]
    expect(createCall.data).toEqual([
      { productId: 'product_1', serviceId: 'svc_allowed', label: 'Book installation', sortOrder: 0 },
    ])
    expect(prismaMock.productServiceLink.deleteMany).toHaveBeenCalledWith({ where: { productId: 'product_1' } })
  })

  it('returns 403 when product does not belong to vendor store', async () => {
    mockAuth(true)
    prismaMock.product.findUnique.mockResolvedValue({
      id: 'product_1',
      storeId: 'other_store',
    })

    const res = await PUT(buildRequest({ name: 'Product', description: 'd', price: '10', stock: '5', categoryId: 'cat_1' }, true), { params: { id: 'product_1' } })
    expect(res.status).toBe(403)
    expect(prismaMock.productServiceLink.createMany).not.toHaveBeenCalled()
  })
})
