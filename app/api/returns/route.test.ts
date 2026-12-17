import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const prismaMock = vi.hoisted(() => ({
  orderItem: { findMany: vi.fn() },
  returnRequest: { findMany: vi.fn(), findFirst: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn(() => prismaMock) }))

const verifyTokenMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-middleware', () => ({ verifyToken: verifyTokenMock }))

const flagsMock = vi.hoisted(() => ({
  isReturnsFlowEnabled: vi.fn(() => false),
}))
vi.mock('@/lib/feature-flags', () => flagsMock)

const openReturnMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/returns/return-service', () => ({ openReturn: openReturnMock }))

import { POST, GET } from '@/app/api/returns/route'

const CUSTOMER = { authenticated: true, userId: 'cust_1', role: 'CUSTOMER', sessionId: 's' }
const VENDOR = { authenticated: true, userId: 'vend_1', role: 'VENDOR', sessionId: 's' }

function buildRequest(method: 'GET' | 'POST', body: any = null, cookie: string | null = 'tok'): NextRequest {
  const init: any = { method }
  if (body !== null) init.body = JSON.stringify(body)
  if (cookie !== null) init.headers = { cookie: `token=${cookie}` }
  return new NextRequest('http://localhost/api/returns', init)
}

describe('POST /api/returns', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    flagsMock.isReturnsFlowEnabled.mockReturnValue(false)
    verifyTokenMock.mockResolvedValue(CUSTOMER as any)
    prismaMock.orderItem.findMany.mockResolvedValue([
      { id: 'oi_1', order: { userId: 'cust_1' } },
    ])
    openReturnMock.mockResolvedValue({ id: 'rr_1', status: 'PENDING', customerId: 'cust_1' })
  })

  it('returns 404 and makes zero database calls when the flag is unset', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(false)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], reason: 'DAMAGED' }))
    expect(res.status).toBe(404)
    expect(prismaMock.orderItem.findMany).not.toHaveBeenCalled()
    expect(openReturnMock).not.toHaveBeenCalled()
  })

  it('returns 401 when unauthenticated', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    verifyTokenMock.mockResolvedValue({ authenticated: false } as any)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], reason: 'DAMAGED' }, 'tok'))
    expect(res.status).toBe(401)
    expect(prismaMock.orderItem.findMany).not.toHaveBeenCalled()
  })

  it('returns 403 for a non-customer', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    verifyTokenMock.mockResolvedValue(VENDOR as any)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], reason: 'DAMAGED' }))
    expect(res.status).toBe(403)
  })

  it('rejects unknown body fields', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], bogus: 1 }))
    expect(res.status).toBe(400)
    expect(prismaMock.orderItem.findMany).not.toHaveBeenCalled()
  })

  it('returns 400 when orderItemIds is missing', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const res = await POST(buildRequest('POST', { reason: 'DAMAGED' }))
    expect(res.status).toBe(400)
  })

  it('returns 400 when orderItemIds is empty', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const res = await POST(buildRequest('POST', { orderItemIds: [], reason: 'DAMAGED' }))
    expect(res.status).toBe(400)
  })

  it('returns 400 for an invalid reason', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], reason: 'NOT_A_REASON' }))
    expect(res.status).toBe(400)
  })

  it('returns 404 when an item belongs to another customer', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    prismaMock.orderItem.findMany.mockResolvedValue([
      { id: 'oi_1', order: { userId: 'other' } },
    ])
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], reason: 'DAMAGED' }))
    expect(res.status).toBe(404)
  })

  it('returns 404 when one of several items is not owned by the customer', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    prismaMock.orderItem.findMany.mockResolvedValue([
      { id: 'oi_1', order: { userId: 'cust_1' } },
      { id: 'oi_2', order: { userId: 'other' } },
    ])
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1', 'oi_2'], reason: 'DAMAGED' }))
    expect(res.status).toBe(404)
  })

  it('returns 404 when an item does not exist', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    prismaMock.orderItem.findMany.mockResolvedValue([
      { id: 'oi_1', order: { userId: 'cust_1' } },
    ])
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1', 'oi_missing'], reason: 'DAMAGED' }))
    expect(res.status).toBe(404)
  })

  it('returns 201 with return requests for a single item', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    openReturnMock.mockResolvedValue({ id: 'rr_1', status: 'PENDING', customerId: 'cust_1' })
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], reason: 'DAMAGED', quantity: 1 }))
    const json = await res.json()
    expect(res.status).toBe(201)
    expect(json.returnRequests.length).toBe(1)
    expect(json.returnRequests[0].id).toBe('rr_1')
    expect(openReturnMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ customerId: 'cust_1', orderItemId: 'oi_1' }))
  })

  it('opens a return case for each selected item (multi-item)', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    prismaMock.orderItem.findMany.mockResolvedValue([
      { id: 'oi_1', order: { userId: 'cust_1' } },
      { id: 'oi_2', order: { userId: 'cust_1' } },
    ])
    openReturnMock
      .mockResolvedValueOnce({ id: 'rr_1', status: 'PENDING', customerId: 'cust_1' })
      .mockResolvedValueOnce({ id: 'rr_2', status: 'PENDING', customerId: 'cust_1' })

    const res = await POST(buildRequest('POST', {
      orderItemIds: ['oi_1', 'oi_2'],
      reason: 'NOT_RECEIVED',
      quantity: 1,
    }))
    const json = await res.json()
    expect(res.status).toBe(201)
    expect(json.returnRequests.length).toBe(2)
    expect(json.returnRequests.map((r: any) => r.id)).toEqual(['rr_1', 'rr_2'])
    expect(openReturnMock).toHaveBeenCalledTimes(2)
    expect(openReturnMock).toHaveBeenNthCalledWith(1, expect.anything(), expect.objectContaining({ orderItemId: 'oi_1' }))
    expect(openReturnMock).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({ orderItemId: 'oi_2' }))
  })

  it('still supports the legacy single orderItemId field', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    openReturnMock.mockResolvedValue({ id: 'rr_1', status: 'PENDING', customerId: 'cust_1' })
    const res = await POST(buildRequest('POST', { orderItemId: 'oi_1', reason: 'DAMAGED' }))
    const json = await res.json()
    expect(res.status).toBe(201)
    expect(json.returnRequests.length).toBe(1)
    expect(openReturnMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ orderItemId: 'oi_1' }))
  })
})

describe('GET /api/returns', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    flagsMock.isReturnsFlowEnabled.mockReturnValue(false)
    verifyTokenMock.mockResolvedValue(CUSTOMER as any)
  })

  it('returns 404 and makes zero database calls when the flag is unset', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(false)
    const res = await GET(buildRequest('GET'))
    expect(res.status).toBe(404)
    expect(prismaMock.orderItem.findMany).not.toHaveBeenCalled()
  })

  it('returns the customer\'s requests when flag is set', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    prismaMock.returnRequest.findMany.mockResolvedValue([{ id: 'rr_1', status: 'PENDING' }])
    const res = await GET(buildRequest('GET'))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.returnRequests.length).toBe(1)
    expect(prismaMock.returnRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { customerId: 'cust_1' } })
    )
  })
})
