import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET as listGET, POST as listPOST } from '@/app/api/provider-portfolio/route'

const storeFindUnique = vi.fn()
const portfolioItemFindMany = vi.fn()
const portfolioItemCreate = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    store: { findUnique: storeFindUnique },
    providerPortfolioItem: { findMany: portfolioItemFindMany, create: portfolioItemCreate },
  }),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

import { verifyToken } from '@/lib/auth-middleware'

const mockedVerifyToken = vi.mocked(verifyToken)

beforeEach(() => {
  vi.clearAllMocks()
  mockedVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor_1', role: 'VENDOR' } as any)
})

function buildRequest(url = 'http://localhost/api/provider-portfolio?storeId=cm1a2b3c4d5e6f7g8h9i0j1k2', token = 'token', body?: unknown): NextRequest {
  return new NextRequest(url, {
    method: body ? 'POST' : 'GET',
    headers: { cookie: `token=${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  } as any)
}

describe('Provider portfolio list API', () => {
  it('returns 400 when storeId missing', async () => {
    const response = await listGET(buildRequest('http://localhost/api/provider-portfolio'))
    expect(response.status).toBe(400)
  })

  it('lists portfolio items for a store', async () => {
    portfolioItemFindMany.mockResolvedValue([{ id: 'item_1', storeId: 'store_1', imageUrl: 'https://example.com/a.png' }])
    const response = await listGET(buildRequest())
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.items.length).toBe(1)
  })

  it('returns 401 without token on create', async () => {
    mockedVerifyToken.mockResolvedValue({ authenticated: false, userId: '', role: 'CUSTOMER' } as any)
    const response = await listPOST(buildRequest('http://localhost/api/provider-portfolio?storeId=store_1', '', {
      storeId: 'store_1', imageUrl: 'https://example.com/a.png',
    }))
    expect(response.status).toBe(401)
  })

  it('returns 403 for a customer on create', async () => {
    mockedVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer_1', role: 'CUSTOMER' } as any)
    const response = await listPOST(buildRequest('http://localhost/api/provider-portfolio?storeId=store_1', 'token', {
      storeId: 'store_1', imageUrl: 'https://example.com/a.png',
    }))
    expect(response.status).toBe(403)
  })

  it('returns 404 when vendor has no store', async () => {
    storeFindUnique.mockResolvedValue(null)
    const response = await listPOST(buildRequest('http://localhost/api/provider-portfolio?storeId=cm1a2b3c4d5e6f7g8h9i0j1k2', 'token', {
      storeId: 'cm1a2b3c4d5e6f7g8h9i0j1k2', imageUrl: 'https://example.com/a.png',
    }))
    expect(response.status).toBe(404)
  })

  it('returns 403 when vendor tries to create for another store', async () => {
    storeFindUnique.mockResolvedValue({ id: 'cm9z8y7x6w5v4u3t2s1r0q9p8o' })
    const response = await listPOST(buildRequest('http://localhost/api/provider-portfolio?storeId=cm1a2b3c4d5e6f7g8h9i0j1k2', 'token', {
      storeId: 'cm1a2b3c4d5e6f7g8h9i0j1k2', imageUrl: 'https://example.com/a.png',
    }))
    expect(response.status).toBe(403)
  })

  it('returns 403 when another vendor tries to create for this store', async () => {
    mockedVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor_2', role: 'VENDOR' } as any)
    storeFindUnique.mockResolvedValue({ id: 'cm9z8y7x6w5v4u3t2s1r0q9p8o' })
    const response = await listPOST(buildRequest('http://localhost/api/provider-portfolio?storeId=cm1a2b3c4d5e6f7g8h9i0j1k2', 'token', {
      storeId: 'cm1a2b3c4d5e6f7g8h9i0j1k2', imageUrl: 'https://example.com/a.png',
    }))
    expect(response.status).toBe(403)
  })

  it('creates a portfolio item for the vendor own store', async () => {
    storeFindUnique.mockResolvedValue({ id: 'cm1a2b3c4d5e6f7g8h9i0j1k2' })
    portfolioItemCreate.mockResolvedValue({
      id: 'item_1', storeId: 'cm1a2b3c4d5e6f7g8h9i0j1k2', serviceId: null, imageUrl: 'https://example.com/a.png', caption: null, sortOrder: 0, createdAt: new Date(),
    })
    const response = await listPOST(buildRequest('http://localhost/api/provider-portfolio?storeId=cm1a2b3c4d5e6f7g8h9i0j1k2', 'token', {
      storeId: 'cm1a2b3c4d5e6f7g8h9i0j1k2', imageUrl: 'https://example.com/a.png',
    }))
    const body = await response.json()
    expect(response.status).toBe(201)
    expect(body.item.storeId).toBe('cm1a2b3c4d5e6f7g8h9i0j1k2')
    expect(portfolioItemCreate).toHaveBeenCalledWith({
      data: { storeId: 'cm1a2b3c4d5e6f7g8h9i0j1k2', serviceId: null, imageUrl: 'https://example.com/a.png', caption: null, sortOrder: 0 },
      select: expect.any(Object),
    })
  })
})
