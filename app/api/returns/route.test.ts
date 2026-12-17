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

const openReturnsMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/returns/return-service', () => ({ openReturns: openReturnsMock }))

import { POST, GET } from '@/app/api/returns/route'

const CUSTOMER = { authenticated: true, userId: 'cust_1', role: 'CUSTOMER', sessionId: 's' }
const VENDOR = { authenticated: true, userId: 'vend_1', role: 'VENDOR', sessionId: 's' }

function item(id: string, owned = true) {
  return {
    id,
    order: {
      userId: owned ? 'cust_1' : 'other',
      id: 'order_1',
      status: 'DELIVERED',
      paymentStatus: 'PAID',
      total: 100,
      payment: { id: 'pay_1', amount: 100 },
      items: [{ id, price: 100, quantity: 1 }],
      refunds: [],
      createdAt: new Date('2026-10-20T10:00:00.000Z'),
      completedAt: undefined,
      customerRegion: undefined,
    },
    product: { id: 'p_1', isReturnable: true, store: { userId: 'vend_1', name: 'Store 1' } },
    returnRequests: [],
  }
}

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
    prismaMock.orderItem.findMany.mockResolvedValue([item('oi_1')])
    openReturnsMock.mockResolvedValue([{ id: 'rr_1', status: 'PENDING', customerId: 'cust_1' }])
  })

  afterEach(() => {
    delete process.env.LOCATION_RETURN_WINDOW_ENABLED
  })

  it('returns 404 and makes zero database calls when the flag is unset', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(false)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], amounts: { oi_1: '10.00' } }))
    expect(res.status).toBe(404)
    expect(prismaMock.orderItem.findMany).not.toHaveBeenCalled()
    expect(openReturnsMock).not.toHaveBeenCalled()
  })

  it('returns 401 when unauthenticated', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    verifyTokenMock.mockResolvedValue({ authenticated: false } as any)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], amounts: { oi_1: '10.00' } }, 'tok'))
    expect(res.status).toBe(401)
    expect(prismaMock.orderItem.findMany).not.toHaveBeenCalled()
    expect(openReturnsMock).not.toHaveBeenCalled()
  })

  it('returns 403 for a non-customer', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    verifyTokenMock.mockResolvedValue(VENDOR as any)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], amounts: { oi_1: '10.00' } }))
    expect(res.status).toBe(403)
  })

  it('rejects unknown body fields including the old requestedAmount field', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], requestedAmount: 10 }))
    expect(res.status).toBe(400)
    expect(prismaMock.orderItem.findMany).not.toHaveBeenCalled()
    expect(openReturnsMock).not.toHaveBeenCalled()
  })

  it('returns 400 when orderItemIds is missing', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const res = await POST(buildRequest('POST', { reason: 'DAMAGED', amounts: { oi_1: '10.00' } }))
    expect(res.status).toBe(400)
  })

  it('returns 400 when orderItemIds is empty', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const res = await POST(buildRequest('POST', { orderItemIds: [], reason: 'DAMAGED', amounts: {} }))
    expect(res.status).toBe(400)
  })

  it('returns 400 for an invalid reason', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], amounts: { oi_1: '10.00' }, reason: 'NOT_A_REASON' }))
    expect(res.status).toBe(400)
  })

  it('returns 400 when several items have no per-item amounts', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    prismaMock.orderItem.findMany.mockResolvedValue([item('oi_1'), item('oi_2')])
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1', 'oi_2'], reason: 'DAMAGED' }))
    expect(res.status).toBe(400)
    expect(openReturnsMock).not.toHaveBeenCalled()
  })

  it('returns 400 for an amount given for an unknown item', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], amounts: { oi_1: '10.00', oi_missing: '5.00' } }))
    expect(res.status).toBe(400)
    expect(openReturnsMock).not.toHaveBeenCalled()
  })

  it('returns 404 when one of several items is not owned by the customer', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    prismaMock.orderItem.findMany.mockResolvedValue([
      item('oi_1', true),
      item('oi_2', false),
    ])
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1', 'oi_2'], reason: 'DAMAGED', amounts: { oi_1: '10.00', oi_2: '10.00' } }))
    expect(res.status).toBe(404)
    expect(openReturnsMock).not.toHaveBeenCalled()
  })

  it('returns 201 with return requests for a single item', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    openReturnsMock.mockResolvedValue([{ id: 'rr_1', status: 'PENDING', customerId: 'cust_1' }])
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], reason: 'DAMAGED', amounts: { oi_1: '10.00' } }))
    const json = await res.json()
    expect(res.status).toBe(201)
    expect(json.returnRequests.length).toBe(1)
    expect(json.returnRequests[0].id).toBe('rr_1')
    expect(openReturnsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ customerId: 'cust_1', orderItemIds: ['oi_1'] }))
  })

  it('opens a return case for each selected item with per-item amounts (multi-item)', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    prismaMock.orderItem.findMany.mockResolvedValue([item('oi_1'), item('oi_2')])
    openReturnsMock
      .mockResolvedValue([{ id: 'rr_1', status: 'PENDING', customerId: 'cust_1' }, { id: 'rr_2', status: 'PENDING', customerId: 'cust_1' }])

    const res = await POST(buildRequest('POST', {
      orderItemIds: ['oi_1', 'oi_2'],
      reason: 'NOT_RECEIVED',
      amounts: { oi_1: '20.00', oi_2: '10.00' },
    }))
    const json = await res.json()
    expect(res.status).toBe(201)
    expect(json.returnRequests.length).toBe(2)
    expect(json.returnRequests.map((r: any) => r.id)).toEqual(['rr_1', 'rr_2'])
    expect(openReturnsMock).toHaveBeenCalledTimes(1)
    expect(openReturnsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      customerId: 'cust_1',
      orderItemIds: ['oi_1', 'oi_2'],
      amounts: { oi_1: '20.00', oi_2: '10.00' },
    }))
  })

  it('still supports the legacy single orderItemId field', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    openReturnsMock.mockResolvedValue([{ id: 'rr_1', status: 'PENDING', customerId: 'cust_1' }])
    const res = await POST(buildRequest('POST', { orderItemId: 'oi_1', reason: 'DAMAGED', amounts: { oi_1: '10.00' } }))
    const json = await res.json()
    expect(res.status).toBe(201)
    expect(json.returnRequests.length).toBe(1)
    expect(openReturnsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ orderItemIds: ['oi_1'] }))
  })

  it('maps an open-request conflict to 409 with no partial success', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    prismaMock.orderItem.findMany.mockResolvedValue([item('oi_1'), item('oi_2')])
    const err: any = new Error('OPEN_REQUEST_EXISTS')
    err.status = 409
    err.code = 'OPEN_REQUEST_EXISTS'
    openReturnsMock.mockRejectedValue(err)
    const res = await POST(buildRequest('POST', {
      orderItemIds: ['oi_1', 'oi_2'],
      reason: 'DAMAGED',
      amounts: { oi_1: '10.00', oi_2: '10.00' },
    }))
    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json.code).toBe('OPEN_REQUEST_EXISTS')
  })

  it('maps an item-cap violation to 400', async () => {
    flagsMock.isReturnsFlowEnabled.mockReturnValue(true)
    const err: any = new Error('Requested amount exceeds max refundable')
    err.status = 400
    err.code = 'ITEM_CAP_EXCEEDED'
    openReturnsMock.mockRejectedValue(err)
    const res = await POST(buildRequest('POST', { orderItemIds: ['oi_1'], reason: 'DAMAGED', amounts: { oi_1: '999.00' } }))
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.code).toBe('ITEM_CAP_EXCEEDED')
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
