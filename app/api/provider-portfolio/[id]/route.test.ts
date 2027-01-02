import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET as itemGET, PATCH as itemPATCH, DELETE as itemDELETE } from '@/app/api/provider-portfolio/[id]/route'

const portfolioItemFindUnique = vi.fn()
const portfolioItemUpdate = vi.fn()
const portfolioItemDelete = vi.fn()
const storeFindUnique = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    providerPortfolioItem: { findUnique: portfolioItemFindUnique, update: portfolioItemUpdate, delete: portfolioItemDelete },
    store: { findUnique: storeFindUnique },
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

function buildRequest(url = 'http://localhost/api/provider-portfolio/item_1', token = 'token', body?: unknown, method = 'GET'): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { cookie: `token=${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  } as any)
}

function params(id = 'item_1') { return { params: Promise.resolve({ id }) } }

describe('Provider portfolio item API', () => {
  it('returns 404 when item not found', async () => {
    portfolioItemFindUnique.mockResolvedValue(null)
    const response = await itemGET(buildRequest(), params())
    expect(response.status).toBe(404)
  })

  it('returns the item for any authenticated user (GET is public read)', async () => {
    portfolioItemFindUnique.mockResolvedValue({ id: 'item_1', storeId: 'store_1', imageUrl: 'https://example.com/a.png' })
    const response = await itemGET(buildRequest(), params())
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.item.id).toBe('item_1')
  })

  it('returns 401 without token on PATCH', async () => {
    mockedVerifyToken.mockResolvedValue({ authenticated: false, userId: '', role: 'CUSTOMER' } as any)
    const response = await itemPATCH(buildRequest('http://localhost/api/provider-portfolio/item_1', '', { caption: 'x' }, 'PATCH'), params())
    expect(response.status).toBe(401)
  })

  it('returns 403 when vendor does not own the item', async () => {
    portfolioItemFindUnique.mockResolvedValue({ id: 'item_1', storeId: 'other_store' })
    const response = await itemPATCH(buildRequest('http://localhost/api/provider-portfolio/item_1', 'token', { caption: 'x' }, 'PATCH'), params())
    expect(response.status).toBe(403)
    expect(portfolioItemUpdate).not.toHaveBeenCalled()
  })

  it('updates the item when vendor owns it', async () => {
    portfolioItemFindUnique.mockResolvedValue({ id: 'item_1', storeId: 'cm1a2b3c4d5e6f7g8h9i0j1k2' })
    storeFindUnique.mockResolvedValue({ id: 'cm1a2b3c4d5e6f7g8h9i0j1k2' })
    portfolioItemUpdate.mockResolvedValue({ id: 'item_1', storeId: 'cm1a2b3c4d5e6f7g8h9i0j1k2', caption: 'new caption' })
    const response = await itemPATCH(buildRequest('http://localhost/api/provider-portfolio/item_1', 'token', { caption: 'new caption' }, 'PATCH'), params())
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.item.caption).toBe('new caption')
    expect(portfolioItemUpdate).toHaveBeenCalledWith({
      where: { id: 'item_1' },
      data: { caption: 'new caption' },
      select: expect.any(Object),
    })
  })

  it('returns 403 when vendor does not own the item on DELETE', async () => {
    portfolioItemFindUnique.mockResolvedValue({ id: 'item_1', storeId: 'other_store' })
    const response = await itemDELETE(buildRequest('http://localhost/api/provider-portfolio/item_1', 'token', undefined, 'DELETE'), params())
    expect(response.status).toBe(403)
    expect(portfolioItemDelete).not.toHaveBeenCalled()
  })

  it('deletes the item when vendor owns it', async () => {
    portfolioItemFindUnique.mockResolvedValue({ id: 'item_1', storeId: 'cm1a2b3c4d5e6f7g8h9i0j1k2' })
    storeFindUnique.mockResolvedValue({ id: 'cm1a2b3c4d5e6f7g8h9i0j1k2' })
    portfolioItemDelete.mockResolvedValue({ id: 'item_1' })
    const response = await itemDELETE(buildRequest('http://localhost/api/provider-portfolio/item_1', 'token', undefined, 'DELETE'), params())
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.success).toBe(true)
    expect(portfolioItemDelete).toHaveBeenCalledWith({ where: { id: 'item_1' } })
  })

  it('allows an admin to update any item', async () => {
    mockedVerifyToken.mockResolvedValue({ authenticated: true, userId: 'admin_1', role: 'ADMIN' } as any)
    portfolioItemFindUnique.mockResolvedValue({ id: 'item_1', storeId: 'other_store' })
    portfolioItemUpdate.mockResolvedValue({ id: 'item_1', storeId: 'other_store' })
    const response = await itemPATCH(buildRequest('http://localhost/api/provider-portfolio/item_1', 'token', { caption: 'admin' }, 'PATCH'), params())
    expect(response.status).toBe(200)
  })
})
