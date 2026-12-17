import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  openReturn,
  openReturns,
  vendorRespond,
  adminDecide,
  escalate,
  requestRefundForReturn,
  closeSettledReturn,
} from '@/lib/returns/return-service'

const createRefundMock = vi.hoisted(() => vi.fn().mockResolvedValue({ refunds: [{ alreadyExisted: false }] }))
vi.mock('@/lib/refunds', () => ({ createRefund: createRefundMock }))

const createAuditLogMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('@/lib/audit-log', () => ({ createAuditLog: createAuditLogMock }))

const createNotificationMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('@/lib/notifications', () => ({ createNotification: createNotificationMock }))

import { getPrisma } from '@/lib/prisma'
import { sendEmail } from '@/lib/email'
const getPrismaMock = vi.mocked(getPrisma)
const sendEmailMock = vi.mocked(sendEmail)

const getPolicyMock = vi.hoisted(() => vi.fn().mockResolvedValue({ systemCutoverTimestamp: null } as any))
vi.mock('@/lib/delivery', () => ({ getPolicy: getPolicyMock }))

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  notification: { create: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn(() => mockPrisma) }))

const mockSendEmail = vi.hoisted(() => vi.fn(async () => ({ success: true })))
vi.mock('@/lib/email', () => ({ sendEmail: mockSendEmail }))

const NOW = new Date('2026-10-25T12:00:00.000Z')
const CUSTOMER = 'cust_1'
const VENDOR = 'vend_1'
const ADMIN = 'admin_1'
const ORDER_ITEM = 'oi_1'
const ORDER = 'order_1'

function buildItem(overrides: any = {}) {
  return {
    id: ORDER_ITEM,
    price: 100,
    quantity: 1,
    deliveredAt: new Date('2026-10-20T10:00:00.000Z'),
    productId: 'p_1',
    orderId: ORDER,
    product: { id: 'p_1', isReturnable: true },
    returnRequests: [],
    order: {
      id: ORDER,
      userId: CUSTOMER,
      status: 'DELIVERED',
      paymentStatus: 'PAID',
      total: 100,
      payment: { id: 'pay_1', amount: 100 },
      items: [{ id: ORDER_ITEM, price: 100, quantity: 1 }],
      refunds: [],
    },
    ...overrides,
  }
}

type BuildClientOptions = {
  item?: any
  existingRequests?: any[]
  txLockedStatus?: string | null
  seq?: string[]
}

function buildClient({ item, existingRequests = [], txLockedStatus = null, seq }: BuildClientOptions = {}) {
  const it = item ?? buildItem()
  const requests = existingRequests.map((r) => ({ ...r }))
  const events: any[] = []
  const fullRequest = (r: any) => ({
    ...r,
    orderItem: {
      id: it.id,
      orderId: it.orderId,
      price: it.price,
      quantity: it.quantity,
      deliveredAt: it.deliveredAt,
      order: it.order,
      product: it.product,
    },
  })
  const client: any = {
    calls: [] as string[],
    orderItem: {
      findUnique: vi.fn(async (args: any) => {
        client.calls.push('orderItem.findUnique')
        if (args?.where?.id !== it.id) return null
        return { ...it, returnRequests: requests }
      }),
    },
    returnRequest: {
      findMany: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.findMany')
        const where = args?.where ?? {}
        return requests.filter((r) => {
          if (where.orderItemId !== undefined && r.orderItemId !== where.orderItemId) return false
          return true
        })
      }),
      findUnique: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.findUnique')
        const found = requests.find((r) => r.id === args?.where?.id)
        return found ? fullRequest(found) : null
      }),
      findFirst: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.findFirst')
        const where = args?.where ?? {}
        return (
          requests.find((r) => {
            if (where.orderItemId !== undefined && r.orderItemId !== where.orderItemId) return false
            if (where.status?.in !== undefined && !where.status.in.includes(r.status)) return false
            return true
          }) ?? null
        )
      }),
      create: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.create')
        const id = 'rr_' + (requests.length + 1)
        const r = { id, ...args.data, status: args.data.status }
        requests.push(r)
        return r
      }),
      update: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.update')
        const idx = requests.findIndex((r) => r.id === args.where.id)
        if (idx === -1) return null
        requests[idx] = { ...requests[idx], ...args.data }
        return requests[idx]
      }),
    },
    returnRequestEvent: {
      create: vi.fn(async (args: any) => {
        client.calls.push('returnRequestEvent.create')
        events.push(args.data)
        return args.data
      }),
    },
    returnRequestAttachment: {
      create: vi.fn(async (args: any) => {
        client.calls.push('returnRequestAttachment.create')
        return args.data
      }),
    },
    refund: {
      findFirst: vi.fn(async () => null),
    },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (callback: any) => {
      const tx: any = {
        returnRequest: {
          findFirst: vi.fn(async (args: any) => {
            const where = args?.where ?? {}
            const base = txLockedStatus ?? 'PENDING'
            const r = requests.find((rr) => rr.orderItemId === where.orderItemId && where.status?.in.includes(rr.status))
            if (!r) return null
            return { ...r, status: base }
          }),
          findUnique: vi.fn(async (args: any) => {
            const r = requests.find((rr) => rr.id === args?.where?.id)
            if (!r) return null
            return { ...fullRequest(r), status: txLockedStatus ?? r.status }
          }),
          create: vi.fn(async (args: any) => {
            const id = 'rr_' + (requests.length + 1)
            const r = { id, ...args.data }
            requests.push(r)
            return r
          }),
          update: vi.fn(async (args: any) => {
            if (seq) seq.push('tx-update')
            const idx = requests.findIndex((r) => r.id === args.where.id)
            requests[idx] = { ...requests[idx], ...args.data }
            return requests[idx]
          }),
        },
        returnRequestEvent: {
          create: vi.fn(async (args: any) => {
            events.push(args.data)
            return args.data
          }),
        },
        refund: {
          findFirst: vi.fn(async () => null),
        },
        $queryRaw: vi.fn(async () => []),
      }
      return callback(tx)
    }),
  }
  return { client, events, requests, calls: client.calls }
}

function buildMultiClient({ existingRequests = [], txLockedStatus = null }: any = {}) {
  const order = {
    id: ORDER,
    userId: CUSTOMER,
    status: 'DELIVERED',
    paymentStatus: 'PAID',
    total: 100,
    createdAt: new Date('2026-10-20T10:00:00.000Z'),
    completedAt: undefined,
    customerRegion: undefined,
    payment: { id: 'pay_1', amount: 100 },
    items: [
      { id: 'i1', price: 60, quantity: 1 },
      { id: 'i2', price: 40, quantity: 1 },
    ],
    refunds: [],
  }
  const baseItems = [
    { id: 'i1', price: 60, quantity: 1, deliveredAt: new Date('2026-10-20T10:00:00.000Z'), productId: 'p_1', orderId: ORDER, product: { id: 'p_1', isReturnable: true }, order },
    { id: 'i2', price: 40, quantity: 1, deliveredAt: new Date('2026-10-20T10:00:00.000Z'), productId: 'p_2', orderId: ORDER, product: { id: 'p_2', isReturnable: true }, order },
  ]
  const byId = new Map<string, any>(baseItems.map((b) => [b.id, b]))
  const requests: any[] = existingRequests.map((r: any) => ({ ...r }))
  const events: any[] = []
  const fullRequest = (r: any) => {
    const base = byId.get(r.orderItemId)
    return {
      ...r,
      orderItem: {
        id: base.id,
        orderId: base.orderId,
        price: base.price,
        quantity: base.quantity,
        deliveredAt: base.deliveredAt,
        order,
        product: base.product,
      },
    }
  }
  const client: any = {
    calls: [] as string[],
    orderItem: {
      findUnique: vi.fn(async (args: any) => {
        client.calls.push('orderItem.findUnique')
        const base = byId.get(args?.where?.id)
        if (!base) return null
        return { ...base, returnRequests: requests.filter((rr) => rr.orderItemId === base.id) }
      }),
      findMany: vi.fn(async (args: any) => {
        client.calls.push('orderItem.findMany')
        const wanted = args?.where?.id?.in ?? baseItems.map((b) => b.id)
        return baseItems
          .filter((base) => wanted.includes(base.id))
          .map((base) => ({ ...base, returnRequests: requests.filter((rr) => rr.orderItemId === base.id) }))
      }),
    },
    returnRequest: {
      findMany: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.findMany')
        const where = args?.where ?? {}
        return requests.filter((r) => (where.orderItemId !== undefined ? r.orderItemId === where.orderItemId : true))
      }),
      findUnique: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.findUnique')
        const found = requests.find((r) => r.id === args?.where?.id)
        return found ? fullRequest(found) : null
      }),
      findFirst: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.findFirst')
        const where = args?.where ?? {}
        return (
          requests.find((r) => {
            if (where.orderItemId !== undefined && r.orderItemId !== where.orderItemId) return false
            if (where.status?.in !== undefined && !where.status.in.includes(r.status)) return false
            return true
          }) ?? null
        )
      }),
      create: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.create')
        const id = 'rr_' + (requests.length + 1)
        const r = { id, ...args.data, status: args.data.status }
        requests.push(r)
        return r
      }),
      update: vi.fn(async (args: any) => {
        client.calls.push('returnRequest.update')
        const idx = requests.findIndex((r) => r.id === args.where.id)
        if (idx === -1) return null
        requests[idx] = { ...requests[idx], ...args.data }
        return requests[idx]
      }),
    },
    returnRequestEvent: {
      create: vi.fn(async (args: any) => {
        client.calls.push('returnRequestEvent.create')
        events.push(args.data)
        return args.data
      }),
    },
    returnRequestAttachment: {
      create: vi.fn(async (args: any) => {
        client.calls.push('returnRequestAttachment.create')
        return args.data
      }),
    },
    refund: {
      findFirst: vi.fn(async () => null),
    },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (callback: any) => {
      const tx: any = {
        returnRequest: {
          findFirst: vi.fn(async (args: any) => {
            const where = args?.where ?? {}
            const base = txLockedStatus ?? 'PENDING'
            const r = requests.find((rr) => rr.orderItemId === where.orderItemId && where.status?.in.includes(rr.status))
            if (!r) return null
            return { ...fullRequest(r), status: base }
          }),
          findUnique: vi.fn(async (args: any) => {
            const r = requests.find((rr) => rr.id === args?.where?.id)
            if (!r) return null
            return { ...fullRequest(r), status: txLockedStatus ?? r.status }
          }),
          create: vi.fn(async (args: any) => {
            const id = 'rr_' + (requests.length + 1)
            const r = { id, ...args.data }
            requests.push(r)
            return r
          }),
          update: vi.fn(async (args: any) => {
            const idx = requests.findIndex((r) => r.id === args.where.id)
            requests[idx] = { ...requests[idx], ...args.data }
            return requests[idx]
          }),
        },
        returnRequestEvent: { create: vi.fn(async (args: any) => { events.push(args.data); return args.data }) },
        returnRequestAttachment: { create: vi.fn(async (args: any) => args.data) },
        refund: { findFirst: vi.fn(async () => null) },
        $queryRaw: vi.fn(async () => []),
      }
      return callback(tx)
    }),
  }
  return { client, events, requests, calls: client.calls }
}

function refundCalls() {
  return createRefundMock.mock.calls.map((args: any) => args[0])
}

describe('return-service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    createRefundMock.mockResolvedValue({ refunds: [{ alreadyExisted: false }] })
  })

  describe('openReturn', () => {
    it('customer opens a PENDING request and writes exactly one RETURN_OPENED event', async () => {
      const { client, events } = buildClient()
      const result = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        quantity: 1,
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      expect(result.status).toBe('PENDING')
      expect(result.customerId).toBe(CUSTOMER)
      expect(result.orderItemId).toBe(ORDER_ITEM)
      const opened = events.filter((e) => e.eventType === 'RETURN_OPENED')
      expect(opened.length).toBe(1)
      expect(opened[0].createdBy).toBe(CUSTOMER)
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('rejects amounts above the cap, zero, negative and three-decimal', async () => {
      const { client } = buildClient()
      const base = {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      }
      for (const amount of [150, 0, -5, 10.123]) {
        await expect(openReturn(client, { ...base, requestedAmount: amount })).rejects.toMatchObject({
          status: 400,
        })
      }
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('rejects a duplicate open request with OPEN_REQUEST_EXISTS', async () => {
      const existing = [{ id: 'rr_existing', status: 'PENDING', orderItemId: ORDER_ITEM }]
      const { client } = buildClient({ existingRequests: existing })
      await expect(
        openReturn(client, {
          customerId: CUSTOMER,
          orderItemId: ORDER_ITEM,
          reason: 'DAMAGED',
          windowDays: 7,
          vendorResponseHours: 72,
          now: NOW,
        })
      ).rejects.toMatchObject({ code: 'OPEN_REQUEST_EXISTS', status: 409 })
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('manual order follows the completedAt-based window and records the policy basis', async () => {
      process.env.LOCATION_RETURN_WINDOW_ENABLED = 'true'
      getPolicyMock.mockResolvedValue({ systemCutoverTimestamp: new Date('2026-09-01T00:00:00.000Z') } as any)
      try {
        const base = buildItem()
        const completedAt = new Date('2026-10-20T10:00:00.000Z')
        const createdAt = new Date('2026-10-01T00:00:00.000Z')
        const { client } = buildClient({
          item: {
            ...base,
            order: {
              ...base.order,
              createdAt,
              completedAt,
              customerRegion: 'Greater Accra',
              status: 'DELIVERED',
              paymentStatus: 'PAID',
            },
          },
        })
        const now = new Date(completedAt.getTime() + 23 * 60 * 60 * 1000)
        const rr = await openReturn(client, {
          customerId: CUSTOMER,
          orderItemId: ORDER_ITEM,
          reason: 'NOT_AS_DESCRIBED',
          windowDays: 7,
          vendorResponseHours: 72,
          now,
        })
        expect(rr.status).toBe('PENDING')
        const snap = rr.policySnapshot as any
        expect(snap.windowDays).toBe(1)
        expect(snap.region).toBe('Greater Accra')
        expect(snap.ruleVersion).toBe('location-window-v1')
        expect(snap.windowStart).toBe(completedAt.toISOString())
        expect(createRefundMock).not.toHaveBeenCalled()
      } finally {
        delete process.env.LOCATION_RETURN_WINDOW_ENABLED
      }
    })
  })

  describe('openReturns', () => {
    const baseInput = {
      customerId: CUSTOMER,
      orderItemIds: ['i1', 'i2'],
      reason: 'NOT_AS_DESCRIBED',
      quantity: 1,
      windowDays: 7,
      vendorResponseHours: 72,
      now: NOW,
    }

    it('opens one case per item, each with its own amount, in a single transaction', async () => {
      const { client, events, requests } = buildMultiClient()
      const results: any[] = await openReturns(client, { ...baseInput, amounts: { i1: '20.00', i2: 10 } })
      expect(results).toHaveLength(2)
      expect(results.map((r) => r.status).every((s) => s === 'PENDING')).toBe(true)
      expect(results.map((r) => r.orderItemId)).toEqual(['i1', 'i2'])
      expect(requests).toHaveLength(2)
      const opened = events.filter((e) => e.eventType === 'RETURN_OPENED')
      expect(opened).toHaveLength(2)
      const [snap1, snap2] = requests.map((r) => r.policySnapshot as any)
      expect(snap1.requestedAmount).toBe('20.00')
      expect(snap2.requestedAmount).toBe('10.00')
      expect(client.$transaction).toHaveBeenCalledTimes(1)
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('defaults each item to its share of what was paid when no amount is given', async () => {
      const { client, requests } = buildMultiClient()
      // i1 is 60% of a 100 payment, i2 is 40%
      await openReturns(client, { ...baseInput })
      const [snap1, snap2] = requests.map((r) => r.policySnapshot as any)
      expect(snap1.requestedAmount).toBe('60.00')
      expect(snap2.requestedAmount).toBe('40.00')
      expect(requests).toHaveLength(2)
    })

    it('rejects an item amount above its share of what was paid', async () => {
      const { client, requests } = buildMultiClient()
      await expect(openReturns(client, { ...baseInput, amounts: { i1: 999 } })).rejects.toMatchObject({
        status: 400,
        code: 'ITEM_CAP_EXCEEDED',
      })
      expect(requests).toHaveLength(0)
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('rejects zero, negative and three-decimal item amounts', async () => {
      const { client, requests } = buildMultiClient()
      for (const amounts of [{ i1: 0 }, { i2: -5 }, { i1: 10.123 }, { i2: '20.001' }] as Record<string, number | string>[]) {
        await expect(openReturns(client, { ...baseInput, amounts })).rejects.toMatchObject({ status: 400 })
      }
      expect(requests).toHaveLength(0)
    })

    it('total claims must not exceed what the buyer paid', async () => {
      const { client, requests } = buildMultiClient()
      // i1 is 60 of the 100 paid and i2 is 40: claiming both in full equals the amount paid, allowed.
      await openReturns(client, { ...baseInput, amounts: { i1: 60, i2: 40 } })
      expect(requests).toHaveLength(2)

      const { client: c2, requests: r2 } = buildMultiClient()
      // i2's own cap is 40: claiming more is rejected, so the total can never creep past what was paid.
      await expect(openReturns(c2, { ...baseInput, amounts: { i1: 60, i2: 40.01 } })).rejects.toMatchObject({
        status: 400,
        code: 'ITEM_CAP_EXCEEDED',
      })
      expect(r2).toHaveLength(0)
    })

    it('is all-or-nothing: one blocked item aborts the whole batch', async () => {
      const existing = [{ id: 'rr_existing', status: 'PENDING', orderItemId: 'i2' }]
      const { client, requests } = buildMultiClient({ existingRequests: existing })
      await expect(openReturns(client, { ...baseInput, amounts: { i1: 20, i2: 10 } })).rejects.toMatchObject({
        status: 409,
        code: 'OPEN_REQUEST_EXISTS',
      })
      // The pre-existing request stays, nothing new was created
      expect(requests).toHaveLength(1)
      expect(requests[0].orderItemId).toBe('i2')
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('resubmitting an open item creates no duplicate', async () => {
      const { client, requests } = buildMultiClient()
      await openReturns(client, { ...baseInput, orderItemIds: ['i1'], amounts: { i1: 20 } })
      expect(requests).toHaveLength(1)
      await expect(openReturns(client, { ...baseInput, orderItemIds: ['i1'], amounts: { i1: 20 } })).rejects.toMatchObject({
        status: 409,
        code: 'OPEN_REQUEST_EXISTS',
      })
      expect(requests).toHaveLength(1)
      expect(createRefundMock).not.toHaveBeenCalled()
    })
  })

  describe('vendorRespond', () => {
    it('vendor accepts: transitions to AWAITING_REFUND, one VENDOR_ACCEPTED event, refund requested once', async () => {
      const { client, events, requests } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      const updated = await vendorRespond(client, {
        returnRequestId: rr.id,
        decision: 'APPROVE',
        vendorId: VENDOR,
        now: NOW,
      })
      expect(updated.status).toBe('AWAITING_REFUND')
      const accepted = events.filter((e) => e.eventType === 'VENDOR_ACCEPTED')
      expect(accepted.length).toBe(1)
      expect(accepted[0].createdBy).toBe(VENDOR)
      const calls = refundCalls()
      expect(calls.length).toBe(1)
      expect(calls[0].source).toBe('RETURN')
      expect(calls[0].reference).toBe(rr.id)
      expect(calls[0].returnRequestId).toBe(rr.id)
      expect(calls[0].items[0].orderItemId).toBe(ORDER_ITEM)
      expect(calls[0].items[0].amount).toBe(100)
    })

    it('vendor rejects: transitions to ESCALATED, one VENDOR_REJECTED event, no refund', async () => {
      const { client, events } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'DAMAGED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      const updated = await vendorRespond(client, {
        returnRequestId: rr.id,
        decision: 'DENY',
        note: 'not valid',
        vendorId: VENDOR,
        now: NOW,
      })
      expect(updated.status).toBe('ESCALATED')
      const rejected = events.filter((e) => e.eventType === 'VENDOR_REJECTED')
      expect(rejected.length).toBe(1)
      expect(rejected[0].createdBy).toBe(VENDOR)
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('a second state change on an already-moved request is rejected', async () => {
      const { client } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await vendorRespond(client, { returnRequestId: rr.id, decision: 'APPROVE', vendorId: VENDOR, now: NOW })
      // status is now AWAITING_REFUND; another vendor response is rejected
      await expect(
        vendorRespond(client, { returnRequestId: rr.id, decision: 'APPROVE', vendorId: VENDOR, now: NOW })
      ).rejects.toMatchObject({ status: 409 })
    })

    it('in-lock re-check rejects when the status changed inside the transaction', async () => {
      const { client } = buildClient({ txLockedStatus: 'AWAITING_REFUND' })
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await expect(
        vendorRespond(client, { returnRequestId: rr.id, decision: 'APPROVE', vendorId: VENDOR, now: NOW })
      ).rejects.toMatchObject({ code: 'CONFLICT', status: 409 })
    })

    it('service rejects unknown fields and removed aliases', async () => {
      const { client } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      const base = { returnRequestId: rr.id, vendorId: VENDOR, now: NOW }
      await expect(vendorRespond(client, { ...base, decision: 'APPROVE', accept: true } as any)).rejects.toMatchObject({
        status: 400,
        code: 'UNKNOWN_FIELD',
      })
      await expect(vendorRespond(client, { ...base, decision: 'APPROVE', accepted: true } as any)).rejects.toMatchObject({
        status: 400,
      })
      await expect(vendorRespond(client, { ...base, decision: 'APPROVE', response: 'x' } as any)).rejects.toMatchObject({
        status: 400,
      })
      await expect(vendorRespond(client, { ...base, decision: 'APPROVE', action: 'x' } as any)).rejects.toMatchObject({
        status: 400,
      })
      await expect(vendorRespond(client, { ...base, decision: 'APPROVE', reason: 'x' } as any)).rejects.toMatchObject({
        status: 400,
      })
      await expect(vendorRespond(client, { ...base, decision: 'APPROVE', rejectionReason: 'x' } as any)).rejects.toMatchObject({
        status: 400,
      })
      await expect(
        vendorRespond(client, { ...base, decision: 'APPROVE', acceptedAmount: 50 } as any)
      ).rejects.toMatchObject({ status: 400 })
      await expect(
        vendorRespond(client, { ...base, decision: 'APPROVE', refundAmount: 50 } as any)
      ).rejects.toMatchObject({ status: 400 })
      // alias for returnRequestId is rejected too
      await expect(vendorRespond(client, { id: rr.id, decision: 'APPROVE' } as any)).rejects.toMatchObject({
        status: 400,
      })
      // valid single-name body still works with an amount
      const updated = await vendorRespond(client, { ...base, decision: 'APPROVE', amount: 50 })
      expect(updated.status).toBe('AWAITING_REFUND')
      const calls = refundCalls()
      expect(calls.length).toBe(1)
      expect(calls[0].items[0].amount).toBe(50)
    })
  })

  describe('adminDecide', () => {
    it('vendor rejects, admin approves a partial amount: refund requested once with that amount', async () => {
      const { client, events } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'WRONG_ITEM',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await vendorRespond(client, { returnRequestId: rr.id, decision: 'DENY', note: 'no', vendorId: VENDOR, now: NOW })
      const updated = await adminDecide(client, {
        returnRequestId: rr.id,
        decision: 'APPROVE',
        amount: 30,
        actorId: ADMIN,
        now: NOW,
      })
      expect(updated.status).toBe('AWAITING_REFUND')
      const approved = events.filter((e) => e.eventType === 'ADMIN_APPROVED')
      expect(approved.length).toBe(1)
      expect(approved[0].createdBy).toBe(ADMIN)
      const calls = refundCalls()
      expect(calls.length).toBe(1)
      expect(calls[0].source).toBe('RETURN')
      expect(calls[0].reference).toBe(rr.id)
      expect(calls[0].items[0].amount).toBe(30)
    })

    it('admin denies: transitions to REJECTED, one ADMIN_DENIED event, no refund requested', async () => {
      const { client, events } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_RECEIVED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await vendorRespond(client, { returnRequestId: rr.id, decision: 'DENY', note: 'no', vendorId: VENDOR, now: NOW })
      const updated = await adminDecide(client, {
        returnRequestId: rr.id,
        decision: 'DENY',
        note: 'ineligible',
        actorId: ADMIN,
        now: NOW,
      })
      expect(updated.status).toBe('REJECTED')
      const denied = events.filter((e) => e.eventType === 'ADMIN_DENIED')
      expect(denied.length).toBe(1)
      expect(denied[0].createdBy).toBe(ADMIN)
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('admin approve above the cap is rejected', async () => {
      const { client } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'DAMAGED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await vendorRespond(client, { returnRequestId: rr.id, decision: 'DENY', note: 'no', vendorId: VENDOR, now: NOW })
      await expect(
        adminDecide(client, { returnRequestId: rr.id, decision: 'APPROVE', amount: 999, actorId: ADMIN, now: NOW })
      ).rejects.toMatchObject({ status: 400 })
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('admin approving several cases cannot refund more than the order total', async () => {
      const { client } = buildMultiClient()
      // Two items: i1 = 60 of the 100 paid, i2 = 40. Caps sum to the order total.
      const rr1 = await openReturn(client, { customerId: CUSTOMER, orderItemId: 'i1', reason: 'DAMAGED', windowDays: 7, vendorResponseHours: 72, now: NOW })
      await vendorRespond(client, { returnRequestId: rr1.id, decision: 'DENY', note: 'no', vendorId: VENDOR, now: NOW })
      await adminDecide(client, { returnRequestId: rr1.id, decision: 'APPROVE', amount: 60, actorId: ADMIN, now: NOW })
      expect(createRefundMock.mock.calls[createRefundMock.mock.calls.length - 1][0].items[0].amount).toBe(60)

      const rr2 = await openReturn(client, { customerId: CUSTOMER, orderItemId: 'i2', reason: 'DAMAGED', windowDays: 7, vendorResponseHours: 72, now: NOW })
      await vendorRespond(client, { returnRequestId: rr2.id, decision: 'DENY', note: 'no', vendorId: VENDOR, now: NOW })
      // i2's own cap is 40: approving more is rejected even though the order total allows it
      await expect(
        adminDecide(client, { returnRequestId: rr2.id, decision: 'APPROVE', amount: 50, actorId: ADMIN, now: NOW })
      ).rejects.toMatchObject({ status: 400, code: 'ITEM_CAP_EXCEEDED' })
      await adminDecide(client, { returnRequestId: rr2.id, decision: 'APPROVE', amount: 40, actorId: ADMIN, now: NOW })
      expect(createRefundMock.mock.calls[createRefundMock.mock.calls.length - 1][0].items[0].amount).toBe(40)

      // The two approvals refund exactly the order total (100), never more.
      const amounts = createRefundMock.mock.calls.map((c: any) => c[0].items[0].amount)
      expect(amounts).toEqual([60, 40])
      expect(amounts.reduce((a: number, b: number) => a + b, 0)).toBe(100)
    })

    it('zero, negative and three-decimal approved amounts are rejected', async () => {
      const { client } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'DAMAGED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await vendorRespond(client, { returnRequestId: rr.id, decision: 'DENY', note: 'no', vendorId: VENDOR, now: NOW })
      for (const amount of [0, -5, 10.123]) {
        await expect(
          adminDecide(client, { returnRequestId: rr.id, decision: 'APPROVE', amount, actorId: ADMIN, now: NOW })
        ).rejects.toMatchObject({ status: 400 })
      }
      expect(createRefundMock).not.toHaveBeenCalled()
    })
  })

  describe('escalate', () => {
    it('SYSTEM can only escalate overdue PENDING requests', async () => {
      const past = new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000)
      const { client, events } = buildClient({
        item: { ...buildItem(), escalationDeadline: past },
      })
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 1,
        now: NOW,
      })
      // force escalation deadline into the past
      await client.returnRequest.update({ where: { id: rr.id }, data: { escalationDeadline: past } })
      const updated = await escalate(client, { returnRequestId: rr.id, actor: 'SYSTEM', now: NOW })
      expect(updated.status).toBe('ESCALATED')
      const esc = events.filter((e: any) => e.eventType === 'ESCALATED')
      expect(esc.length).toBe(1)
      expect(esc[0].createdBy).toBeNull()
    })

    it('SYSTEM cannot escalate before the deadline', async () => {
      const { client } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await expect(
        escalate(client, { returnRequestId: rr.id, actor: 'SYSTEM', now: NOW })
      ).rejects.toMatchObject({ code: 'NOT_OVERDUE', status: 409 })
    })

    it('a customer cannot escalate', async () => {
      const { client } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await expect(
        escalate(client, { returnRequestId: rr.id, actor: 'CUSTOMER', now: NOW })
      ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
    })
  })

  describe('retry after a failed refund', () => {
    it('retries with the identical idempotency input (carried by `reference`) and results in at most one refund', async () => {
      const { client } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      // first attempt fails (Paystack down) - triggered by vendor accept
      createRefundMock.mockRejectedValueOnce(new Error('paystack timeout'))
      await vendorRespond(client, { returnRequestId: rr.id, decision: 'APPROVE', vendorId: VENDOR, now: NOW })
      // retry is idempotent: alreadyExisted (at most one refund)
      createRefundMock.mockResolvedValueOnce({ refunds: [{ alreadyExisted: true }] })
      await requestRefundForReturn(client, { returnRequestId: rr.id, actorRole: 'VENDOR', actorId: VENDOR, now: NOW })
      const calls = refundCalls()
      expect(calls.length).toBe(2)
      // identical idempotency input across attempts, carried by `reference` (= returnRequestId)
      for (const c of calls) {
        expect(c.source).toBe('RETURN')
        expect(c.reference).toBe(rr.id)
        expect(c.returnRequestId).toBe(rr.id)
      }
    })
  })

  describe('call ordering and delegate isolation', () => {
    it('createRefund is invoked after the transaction callback has returned', async () => {
      const order: string[] = []
      const { client } = buildClient({ seq: order })
      createRefundMock.mockImplementation(async () => {
        order.push('create-refund')
        return { refunds: [{ alreadyExisted: false }] }
      })
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await vendorRespond(client, { returnRequestId: rr.id, decision: 'APPROVE', vendorId: VENDOR, now: NOW })
      const txUpdateIdx = order.indexOf('tx-update')
      const createRefundIdx = order.indexOf('create-refund')
      expect(txUpdateIdx).toBeGreaterThanOrEqual(0)
      expect(createRefundIdx).toBeGreaterThan(txUpdateIdx)
    })

    it('the service never touches refund/payment/wallet/vendorBalanceAdjustment/vendorPayout except through createRefund', async () => {
      const { client, calls } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      await vendorRespond(client, { returnRequestId: rr.id, decision: 'APPROVE', vendorId: VENDOR, now: NOW })
      const forbidden = /(refund|payment|wallet|vendorBalanceAdjustment|vendorPayout)/i
      for (const c of client.calls) {
        expect(forbidden.test(c)).toBe(false)
      }
      // the only refund delegate invoked is createRefund (mocked)
      expect(createRefundMock).toHaveBeenCalled()
    })
  })

  describe('closeSettledReturn', () => {
    function buildCloseClient({ status = 'AWAITING_REFUND', refundStatus }: { status?: string; refundStatus?: string } = {}) {
      const events: any[] = []
      const updates: any[] = []
      const client: any = {
        calls: [] as string[],
        returnRequest: {
          findUnique: vi.fn(async () => {
            client.calls.push('returnRequest.findUnique')
            return { id: 'rr_1', status, orderItemId: ORDER_ITEM, customerId: CUSTOMER }
          }),
        },
        refund: {
          findFirst: vi.fn(async () => {
            client.calls.push('refund.findFirst')
            if (refundStatus === undefined) return null
            return { id: 'rf_1', status: refundStatus }
          }),
        },
        $queryRaw: vi.fn(async () => []),
        $transaction: vi.fn(async (callback: any) => {
          const tx: any = {
            returnRequest: {
              findUnique: vi.fn(async () => ({ id: 'rr_1', status, orderItemId: ORDER_ITEM })),
              update: vi.fn(async (args: any) => {
                updates.push(args.data)
                return { id: 'rr_1', status: args.data.status }
              }),
            },
            refund: {
              findFirst: vi.fn(async () => {
                client.calls.push('tx.refund.findFirst')
                if (refundStatus === undefined) return null
                return { id: 'rf_1', status: refundStatus }
              }),
            },
            returnRequestEvent: {
              create: vi.fn(async (args: any) => {
                events.push(args.data)
                return args.data
              }),
            },
            $queryRaw: vi.fn(async () => []),
          }
          return callback(tx)
        }),
      }
      return { client, events, updates }
    }

    it('closes when the linked refund is PROCESSED, writing a RETURN_CLOSED event', async () => {
      const { client, events, updates } = buildCloseClient({ refundStatus: 'PROCESSED' })
      const result = await closeSettledReturn(client, { returnRequestId: 'rr_1', actorId: ADMIN, now: NOW })
      expect(result.status).toBe('CLOSED')
      expect(updates.map((u) => u.status)).toEqual(['CLOSED'])
      const closed = events.filter((e) => e.eventType === 'RETURN_CLOSED')
      expect(closed.length).toBe(1)
      expect(closed[0].createdBy).toBe(ADMIN)
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('leaves AWAITING_REFUND open when the refund is PENDING and reports the refund status', async () => {
      const { client, events, updates } = buildCloseClient({ refundStatus: 'PENDING' })
      const result = await closeSettledReturn(client, { returnRequestId: 'rr_1', actorId: ADMIN, now: NOW })
      expect(result).toMatchObject({ status: 'REFUND_NOT_PROCESSED', returnRequestId: 'rr_1', refundStatus: 'PENDING' })
      expect(updates).toEqual([])
      expect(events).toEqual([])
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('leaves AWAITING_REFUND open when the refund is FAILED and reports the refund status', async () => {
      const { client, events, updates } = buildCloseClient({ refundStatus: 'FAILED' })
      const result = await closeSettledReturn(client, { returnRequestId: 'rr_1', actorId: 'system', now: NOW })
      expect(result).toMatchObject({ status: 'REFUND_NOT_PROCESSED', refundStatus: 'FAILED' })
      expect(updates).toEqual([])
      expect(events).toEqual([])
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('reports NO_REFUND and stays open when no refund is linked', async () => {
      const { client, events, updates } = buildCloseClient({})
      const result = await closeSettledReturn(client, { returnRequestId: 'rr_1', actorId: ADMIN, now: NOW })
      expect(result).toMatchObject({ status: 'NO_REFUND', returnRequestId: 'rr_1' })
      expect(updates).toEqual([])
      expect(events).toEqual([])
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('is a no-op when the request is already CLOSED', async () => {
      const { client, events, updates } = buildCloseClient({ status: 'CLOSED' })
      const result = await closeSettledReturn(client, { returnRequestId: 'rr_1', actorId: ADMIN, now: NOW })
      expect(result).toMatchObject({ status: 'ALREADY_CLOSED', returnRequestId: 'rr_1' })
      expect(updates).toEqual([])
      expect(events).toEqual([])
      expect(createRefundMock).not.toHaveBeenCalled()
    })

    it('rejects removed aliases', async () => {
      const { client } = buildCloseClient({ refundStatus: 'PROCESSED' })
      await expect(closeSettledReturn(client, { returnRequestId: 'rr_1', id: 'rr_1', actorId: ADMIN } as any)).rejects.toMatchObject({
        status: 400,
        code: 'UNKNOWN_FIELD',
      })
      await expect(closeSettledReturn(client, { returnRequestId: 'rr_1', returnId: 'rr_1', actorId: ADMIN } as any)).rejects.toMatchObject({
        status: 400,
      })
      await expect(closeSettledReturn(client, { returnRequestId: 'rr_1', userId: ADMIN, actorId: ADMIN } as any)).rejects.toMatchObject({
        status: 400,
      })
    })
  })

  describe('alias rejection', () => {
    it('openReturn rejects every removed alias', async () => {
      const { client } = buildClient()
      const base = { customerId: CUSTOMER, orderItemId: ORDER_ITEM, reason: 'NOT_AS_DESCRIBED', now: NOW }
      for (const alias of [
        { userId: CUSTOMER },
        { customerUserId: CUSTOMER },
        { itemId: ORDER_ITEM },
        { orderItem: ORDER_ITEM },
        { returnReason: 'DAMAGED' },
        { amount: 50 },
        { refundAmount: 50 },
        { requestedRefundAmount: 50 },
      ] as any) {
        await expect(openReturn(client, { ...base, ...alias })).rejects.toMatchObject({
          status: 400,
          code: 'UNKNOWN_FIELD',
        })
      }
    })

    it('vendorRespond rejects every removed alias', async () => {
      const { client } = buildClient()
      const rr = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        windowDays: 7,
        vendorResponseHours: 72,
        now: NOW,
      })
      const base = { returnRequestId: rr.id, vendorId: VENDOR, now: NOW }
      for (const alias of [
        { id: rr.id },
        { accept: true },
        { accepted: true },
        { response: 'x' },
        { action: 'x' },
        { reason: 'x' },
        { rejectionReason: 'x' },
        { acceptedAmount: 50 },
        { refundAmount: 50 },
      ] as any) {
        await expect(vendorRespond(client, { ...base, ...alias })).rejects.toMatchObject({
          status: 400,
          code: 'UNKNOWN_FIELD',
        })
      }
      await expect(vendorRespond(client, { id: rr.id, decision: 'APPROVE' } as any)).rejects.toMatchObject({ status: 400 })
      // invalid decision value is rejected
      await expect(vendorRespond(client, { ...base, decision: 'MAYBE' })).rejects.toMatchObject({ status: 400 })
    })

    it('adminDecide rejects every removed alias', async () => {
      const { client } = buildClient()
      const base = { returnRequestId: 'rr_1', decision: 'DENY', note: 'no', actorId: ADMIN, now: NOW }
      for (const alias of [
        { id: 'rr_1' },
        { returnId: 'rr_1' },
        { approve: true },
        { approved: true },
        { action: 'x' },
        { response: 'x' },
        { approvedAmount: 10 },
        { refundAmount: 10 },
        { adminNote: 'x' },
        { reason: 'x' },
        { userId: ADMIN },
      ] as any) {
        await expect(adminDecide(client, { ...base, ...alias })).rejects.toMatchObject({
          status: 400,
          code: 'UNKNOWN_FIELD',
        })
      }
      await expect(adminDecide(client, { ...base, decision: 'MAYBE' })).rejects.toMatchObject({ status: 400 })
    })

    it('requestRefundForReturn rejects removed aliases', async () => {
      const { client } = buildClient()
      const base = { returnRequestId: 'rr_1', actorRole: 'VENDOR', actorId: VENDOR, now: NOW }
      for (const alias of [
        { id: 'rr_1' },
        { approvedAmount: 10 },
        { acceptedAmount: 10 },
        { userId: VENDOR },
      ] as any) {
        await expect(requestRefundForReturn(client, { ...base, ...alias })).rejects.toMatchObject({
          status: 400,
          code: 'UNKNOWN_FIELD',
        })
      }
    })

    it('escalate rejects removed aliases', async () => {
      const { client } = buildClient()
      const base = { returnRequestId: 'rr_1', actor: 'ADMIN', now: NOW }
      for (const alias of [
        { id: 'rr_1' },
        { returnId: 'rr_1' },
        { actorRole: 'ADMIN' },
        { vendorDeadlinePassed: true },
      ] as any) {
        await expect(escalate(client, { ...base, ...alias })).rejects.toMatchObject({
          status: 400,
          code: 'UNKNOWN_FIELD',
        })
      }
    })
  })

  describe('openReturn store owner notification', () => {
    const OWNER = { id: VENDOR, email: 'vendor@example.com', profile: { emailNotifications: true } }

    beforeEach(() => {
      process.env.BUSINESS_DAY_RETURN_REVIEW_ENABLED = 'false'
      getPolicyMock.mockResolvedValue({ systemCutoverTimestamp: null } as any)
      mockPrisma.user.findUnique.mockResolvedValue(OWNER)
      mockPrisma.notification.create.mockResolvedValue({ id: 'notif_1' })
      mockSendEmail.mockResolvedValue({ success: true })
    })

    afterEach(() => {
      delete process.env.BUSINESS_DAY_RETURN_REVIEW_ENABLED
      vi.clearAllMocks()
      createRefundMock.mockResolvedValue({ refunds: [{ alreadyExisted: false }] })
    })

    function itemWithStore(overrides: any = {}) {
      return buildItem({
        product: { id: 'p_1', isReturnable: true, store: { userId: VENDOR, name: 'Store 1' } },
        ...overrides,
      })
    }

    it('notifies the store owner once in-app and by email when a return is opened', async () => {
      const { client } = buildClient({ item: itemWithStore() })
      const result = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        quantity: 1,
        now: NOW,
      })
      expect(result.status).toBe('PENDING')
      expect(mockPrisma.notification.create).toHaveBeenCalledTimes(1)
      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: {
          userId: VENDOR,
          type: 'ORDER_STATUS_UPDATED',
          title: 'Return requested',
          message: expect.stringContaining('A customer has requested a return on order #ORDER_1'),
        },
      })
      expect(mockSendEmail).toHaveBeenCalledTimes(1)
      const emailParams = ((mockSendEmail.mock.calls as any)[0] ?? [])[0] as any
      expect(emailParams.to).toBe('vendor@example.com')
      expect(emailParams.subject).toContain('#ORDER_1')
    })

    it('sends the in-app notification but no email when email notifications are opted out', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ ...OWNER, profile: { emailNotifications: false } })
      const { client } = buildClient({ item: itemWithStore() })
      await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'DAMAGED',
        quantity: 1,
        now: NOW,
      })
      expect(mockPrisma.notification.create).toHaveBeenCalledTimes(1)
      expect(mockSendEmail).not.toHaveBeenCalled()
    })

    it('skips notification entirely when there is no store owner', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(null)
      const { client } = buildClient({ item: itemWithStore() })
      await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        quantity: 1,
        now: NOW,
      })
      expect(mockPrisma.user.findUnique).toHaveBeenCalledTimes(1)
      expect(mockPrisma.notification.create).not.toHaveBeenCalled()
      expect(mockSendEmail).not.toHaveBeenCalled()
    })

    it('never fails the return when the notification fails', async () => {
      mockPrisma.notification.create.mockRejectedValue(new Error('notification down'))
      const { client } = buildClient({ item: itemWithStore() })
      const result = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        quantity: 1,
        now: NOW,
      })
      expect(result.status).toBe('PENDING')
      expect(result.id).toBe('rr_1')
    })

    it('does not notify when getPrisma fails to resolve the owner', async () => {
      getPrismaMock.mockReturnValueOnce(({ user: { findUnique: vi.fn(() => { throw new Error('db down') }) } } as any))
      const { client } = buildClient({ item: itemWithStore() })
      const result = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        quantity: 1,
        now: NOW,
      })
      expect(result.status).toBe('PENDING')
    })
  })

  describe('openReturn business-day return review deadline', () => {
    const CUTOVER = new Date('2026-10-01T00:00:00.000Z')
    const FRIDAY = new Date('2026-10-23T17:00:00.000Z')

    function postCutoverOrder() {
      return {
        id: ORDER,
        userId: CUSTOMER,
        status: 'DELIVERED',
        paymentStatus: 'PAID',
        total: 100,
        payment: { id: 'pay_1', amount: 100 },
        items: [{ id: ORDER_ITEM, price: 100, quantity: 1 }],
        refunds: [],
        createdAt: new Date('2026-10-23T10:00:00.000Z'),
        completedAt: undefined,
      }
    }

    function preCutoverOrder() {
      return { ...postCutoverOrder(), createdAt: new Date('2026-09-10T10:00:00.000Z') }
    }

    beforeEach(() => {
      process.env.BUSINESS_DAY_RETURN_REVIEW_ENABLED = 'true'
      mockSendEmail.mockResolvedValue({ success: true })
    })

    afterEach(() => {
      delete process.env.BUSINESS_DAY_RETURN_REVIEW_ENABLED
      vi.clearAllMocks()
      createRefundMock.mockResolvedValue({ refunds: [{ alreadyExisted: false }] })
    })

    it('Friday 17:00 gives Monday 17:00 with no holidays', async () => {
      getPolicyMock.mockResolvedValue({ systemCutoverTimestamp: CUTOVER, holidayList: [] } as any)
      const { client } = buildClient({ item: buildItem({ order: postCutoverOrder() }) })
      const result = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        quantity: 1,
        now: FRIDAY,
      })
      expect(result.escalationDeadline).toEqual(new Date('2026-10-26T17:00:00.000Z'))
      expect(result.policySnapshot.businessDayRule).toBe(true)
      expect(result.policySnapshot.businessDays).toBe(1)
      expect(result.policySnapshot.returnReviewRuleVersion).toBe('business-day-1')
    })

    it('a Monday holiday pushes the deadline to Tuesday 17:00', async () => {
      getPolicyMock.mockResolvedValue({ systemCutoverTimestamp: CUTOVER, holidayList: ['2026-10-26'] } as any)
      const { client } = buildClient({ item: buildItem({ order: postCutoverOrder() }) })
      const result = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'DAMAGED',
        quantity: 1,
        now: FRIDAY,
      })
      expect(result.escalationDeadline).toEqual(new Date('2026-10-27T17:00:00.000Z'))
    })

    it('flag off keeps the 72-hour behaviour', async () => {
      process.env.BUSINESS_DAY_RETURN_REVIEW_ENABLED = 'false'
      getPolicyMock.mockResolvedValue({ systemCutoverTimestamp: CUTOVER, holidayList: [] } as any)
      const { client } = buildClient({ item: buildItem({ order: postCutoverOrder() }) })
      const result = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        quantity: 1,
        now: FRIDAY,
      })
      expect(result.escalationDeadline).toEqual(new Date('2026-10-26T17:00:00.000Z'))
      expect(result.policySnapshot.businessDayRule).toBeUndefined()
    })

    it('pre-cutover orders keep the 72-hour behaviour even with the flag on', async () => {
      getPolicyMock.mockResolvedValue({ systemCutoverTimestamp: CUTOVER, holidayList: [] } as any)
      const { client } = buildClient({ item: buildItem({ order: preCutoverOrder() }) })
      const result = await openReturn(client, {
        customerId: CUSTOMER,
        orderItemId: ORDER_ITEM,
        reason: 'NOT_AS_DESCRIBED',
        quantity: 1,
        now: FRIDAY,
      })
      expect(result.escalationDeadline).toEqual(new Date('2026-10-26T17:00:00.000Z'))
      expect(result.policySnapshot.businessDayRule).toBeUndefined()
    })
  })
})
