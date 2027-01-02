import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { PrismaClient } from '@prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'

const ALLOWED = process.env.ALLOW_DB_TESTS === '1'

function assertLocalDb() {
  const url = process.env.DATABASE_URL
  if (!url) {
    throw new Error('DATABASE_URL is not set')
  }
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    throw new Error('DATABASE_URL is not a valid URL')
  }
  if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error(`DATABASE_URL host must be localhost or 127.0.0.1`)
  }
}

const testDescribe = ALLOWED ? describe : describe.skip

const testPool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  connectionTimeoutMillis: 5000,
})
const prisma = new PrismaClient({ adapter: new PrismaPg(testPool) })

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => prisma,
}))

const adminAuth = vi.hoisted(() => ({ requireAdmin: vi.fn() }))

vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: adminAuth.requireAdmin,
}))

import { POST as createPayout } from '@/app/api/admin/payouts/route'
import { POST as markPaid } from '@/app/api/admin/payouts/[id]/pay/route'
import { getPayoutEligibleBookings } from '@/lib/booking/payouts'
import { requireAdmin } from '@/lib/adminAuth'

const ADMIN_USER_ID = `admin-proof-${Date.now()}`
const ADMIN = { userId: ADMIN_USER_ID, role: 'ADMIN' }

vi.mocked(requireAdmin).mockResolvedValue(ADMIN)

function jsonRequest(url: string, body: unknown) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

// IDs created by this suite so cleanup deletes only its own rows, by id.
// NOTE: ADMIN_USER_ID is deliberately excluded here — it is deleted in afterAll.
const createdUserIds: string[] = []
const createdStoreIds: string[] = []
const createdCategoryIds: string[] = []
const createdServiceIds: string[] = []
const createdSlotIds: string[] = []
const createdBookingIds: string[] = []
const createdPaymentIds: string[] = []
const createdPayoutIds: string[] = []

async function createBatch(body: { vendorId: string; bookingIds: string[]; note?: string }) {
  const res = await createPayout(jsonRequest('http://localhost/api/admin/payouts', body))
  let json: any = null
  try {
    json = await res.json()
  } catch {}
  if (res.status === 200 && json?.payout?.id) {
    createdPayoutIds.push(json.payout.id)
  }
  return { res, json }
}

async function cleanup() {
  const del = (ids: string[], fn: (ids: string[]) => Promise<unknown>) => {
    if (ids.length === 0) return Promise.resolve()
    return fn(ids)
  }
  // Children before parents; every delete is filtered by ids this suite created.
  await del(
    createdPayoutIds,
    (ids) => prisma.auditLog.deleteMany({ where: { entityId: { in: ids }, entityType: 'VENDOR_PAYOUT_METHOD' } })
  )
  await del(createdPayoutIds, (ids) => prisma.vendorPayout.deleteMany({ where: { id: { in: ids } } }))
  await del(createdPaymentIds, (ids) => prisma.bookingPayment.deleteMany({ where: { id: { in: ids } } }))
  await del(createdBookingIds, (ids) => prisma.booking.deleteMany({ where: { id: { in: ids } } }))
  await del(createdSlotIds, (ids) => prisma.bookingSlot.deleteMany({ where: { id: { in: ids } } }))
  await del(createdServiceIds, (ids) => prisma.service.deleteMany({ where: { id: { in: ids } } }))
  await del(createdCategoryIds, (ids) => prisma.serviceCategory.deleteMany({ where: { id: { in: ids } } }))
  await del(createdStoreIds, (ids) => prisma.store.deleteMany({ where: { id: { in: ids } } }))
  await del(createdUserIds, (ids) => prisma.user.deleteMany({ where: { id: { in: ids } } }))

  createdPayoutIds.length = 0
  createdPaymentIds.length = 0
  createdBookingIds.length = 0
  createdSlotIds.length = 0
  createdServiceIds.length = 0
  createdCategoryIds.length = 0
  createdStoreIds.length = 0
  createdUserIds.length = 0
}

let counter = 0

async function makeBooking(existingVendorId?: string, existingStoreId?: string) {
  counter += 1
  const n = counter
  const stamp = `${Date.now()}-${n}`

  let vendorId = existingVendorId
  let user
  if (!vendorId) {
    user = await prisma.user.create({
      data: {
        email: `proof-vendor-${stamp}@example.test`,
        password: 'x',
        role: 'VENDOR',
        status: 'ACTIVE',
        isEmailVerified: true,
      },
    })
    vendorId = user.id
    createdUserIds.push(user.id)
  }

  let storeId = existingStoreId
  if (!storeId) {
    const store = await prisma.store.create({
      data: {
        userId: vendorId,
        name: `Proof Store ${n}`,
        slug: `proof-store-${stamp}`,
        canOfferServices: true,
      },
    })
    storeId = store.id
    createdStoreIds.push(store.id)
  }

  const category = await prisma.serviceCategory.create({
    data: { name: `Proof Category ${n}`, slug: `proof-category-${stamp}` },
  })
  createdCategoryIds.push(category.id)
  const service = await prisma.service.create({
    data: {
      title: `Proof service ${n}`,
      slug: `proof-service-${stamp}`,
      startingPrice: 100,
      pricingType: 'FIXED_PRICE',
      bookingEnabled: true,
      vendorId: storeId,
      categoryId: category.id,
    },
  })
  createdServiceIds.push(service.id)
  const slot = await prisma.bookingSlot.create({
    data: {
      serviceId: service.id,
      vendorId: user ? user.id : vendorId,
      storeId,
      startAt: new Date('2026-12-20T10:00:00Z'),
      endAt: new Date('2026-12-20T11:00:00Z'),
      status: 'AVAILABLE',
      price: 100,
      currency: 'GHS',
      capacity: 1,
      bookedCount: 0,
    },
  })
  createdSlotIds.push(slot.id)
  const booking = await prisma.booking.create({
    data: {
      slotId: slot.id,
      serviceId: service.id,
      vendorId: user ? user.id : vendorId,
      storeId,
      status: 'COMPLETED',
      source: 'ONLINE',
      startAt: new Date('2026-12-20T10:00:00Z'),
      endAt: new Date('2026-12-20T11:00:00Z'),
      servicePrice: 100,
      totalAmount: 100,
      currency: 'GHS',
      completedAt: new Date('2026-12-20T11:00:00Z'),
      policySnapshot: {
        cancelWindowHours: 24,
        cancelRefundPct: 100,
        lateCancelWindowHours: 2,
        lateCancelRefundPct: 50,
        noShowRefundPct: 0,
        providerNoShowRefundPct: 100,
      },
    },
  })
  createdBookingIds.push(booking.id)
  const payment = await prisma.bookingPayment.create({
    data: {
      bookingId: booking.id,
      type: 'DEPOSIT',
      amount: 100,
      currency: 'GHS',
      status: 'PAID',
      reference: `proof-payment-${stamp}`,
      paystackRef: `proof-paystack-${stamp}`,
      paidAt: new Date('2026-12-20T11:05:00Z'),
    },
  })
  createdPaymentIds.push(payment.id)

  return { bookingId: booking.id, vendorId, storeId }
}

testDescribe('server proof: payout admin auth, batching, mark-paid, eligibility', () => {
  beforeAll(async () => {
    assertLocalDb()
    await prisma.user.create({
      data: {
        id: ADMIN_USER_ID,
        email: `admin-proof-${Date.now()}@example.test`,
        password: 'x',
        role: 'ADMIN',
        status: 'ACTIVE',
        isEmailVerified: true,
      },
    })
    // ADMIN_USER_ID is NOT added to createdUserIds — it is deleted in afterAll.
  })

  beforeEach(async () => {
    assertLocalDb()
    vi.mocked(requireAdmin).mockResolvedValue(ADMIN)
  })

  afterEach(async () => {
    await cleanup()
  })

  afterAll(async () => {
    assertLocalDb()
    // Delete the admin user here, after all tests, before disconnect.
    await prisma.user.deleteMany({ where: { id: ADMIN_USER_ID } })
    await prisma.$disconnect()
  })
  testDescribe('admin auth and booking ownership', () => {
    it('every admin payout route rejects a non-admin with 403', async () => {
      vi.mocked(requireAdmin).mockResolvedValueOnce(
        NextResponse.json({ error: 'Admin access required' }, { status: 403 })
      )
      const createRes = await createBatch({ vendorId: 'v', bookingIds: ['b'] })
      expect(createRes.res.status).toBe(403)

      vi.mocked(requireAdmin).mockResolvedValueOnce(
        NextResponse.json({ error: 'Admin access required' }, { status: 403 })
      )
      const payRes = await markPaid(jsonRequest('http://localhost/api/admin/payouts/p/pay', { reference: 'r' }), { params: { id: 'p' } })
      expect(payRes.status).toBe(403)
    })

    it('a booking that is already in a PENDING batch cannot enter a second batch', async () => {
      const b1 = await makeBooking()
      const b2 = await makeBooking(b1.vendorId, b1.storeId)
      const first = await createBatch({ vendorId: b1.vendorId, bookingIds: [b1.bookingId, b2.bookingId] })
      expect(first.res.status).toBe(200)

      const second = await createBatch({ vendorId: b1.vendorId, bookingIds: [b1.bookingId] })
      expect(second.res.status).toBe(409)

      const batches = await prisma.vendorPayout.findMany({
        where: { bookingIds: { has: b1.bookingId }, vendorId: b1.vendorId },
        select: { bookingIds: true },
      })
      expect(batches).toHaveLength(1)
    })

    it('a booking that is already in a PAID batch cannot enter a second batch', async () => {
      const b = await makeBooking()
      const first = await createBatch({ vendorId: b.vendorId, bookingIds: [b.bookingId] })
      expect(first.res.status).toBe(200)
      const payoutId = first.json.payout.id

      const payRes = await markPaid(jsonRequest(`http://localhost/api/admin/payouts/${payoutId}/pay`, { reference: 'MM-PAID-1' }), { params: { id: payoutId } })
      expect(payRes.status).toBe(200)

      const second = await createBatch({ vendorId: b.vendorId, bookingIds: [b.bookingId] })
      expect(second.res.status).toBe(409)
    })
  })

  testDescribe('a batch cannot be marked paid twice', () => {
    it('the first mark-paid succeeds and the second is rejected with 409', async () => {
      const b = await makeBooking()
      const created = await createBatch({ vendorId: b.vendorId, bookingIds: [b.bookingId] })
      expect(created.res.status).toBe(200)
      const { payout } = created.json

      const first = await markPaid(jsonRequest(`http://localhost/api/admin/payouts/${payout.id}/pay`, { reference: 'MM-REF-1' }), { params: { id: payout.id } })
      expect(first.status).toBe(200)

      const second = await markPaid(jsonRequest(`http://localhost/api/admin/payouts/${payout.id}/pay`, { reference: 'MM-REF-2' }), { params: { id: payout.id } })
      expect(second.status).toBe(409)

      const stored = await prisma.vendorPayout.findUniqueOrThrow({ where: { id: payout.id } })
      expect(stored.status).toBe('PAID')
      expect(stored.reference).toBe('MM-REF-1')
      expect(stored.paidAt).not.toBeNull()

      const audit = await prisma.auditLog.findMany({ where: { entityId: payout.id, action: 'PAYOUT_STATUS_UPDATED' } })
      expect(audit).toHaveLength(1)
    })

    it('rejects mark-paid without a payment reference (400) and does not change the batch', async () => {
      const b = await makeBooking()
      const created = await createBatch({ vendorId: b.vendorId, bookingIds: [b.bookingId] })
      const { payout } = created.json

      const missing = await markPaid(jsonRequest(`http://localhost/api/admin/payouts/${payout.id}/pay`, {}), { params: { id: payout.id } })
      expect(missing.status).toBe(400)

      const blank = await markPaid(jsonRequest(`http://localhost/api/admin/payouts/${payout.id}/pay`, { reference: '   ' }), { params: { id: payout.id } })
      expect(blank.status).toBe(400)

      const stored = await prisma.vendorPayout.findUniqueOrThrow({ where: { id: payout.id } })
      expect(stored.status).toBe('PENDING')
      expect(stored.reference).toBeNull()
    })

    it('a booking cannot be claimed by two concurrent batch creations', async () => {
      const b = await makeBooking()

      const results = await Promise.allSettled([
        createBatch({ vendorId: b.vendorId, bookingIds: [b.bookingId] }),
        createBatch({ vendorId: b.vendorId, bookingIds: [b.bookingId] }),
      ])

      const statuses = results.map((r) => (r.status === 'fulfilled' ? r.value.res.status : 'rejected'))
      expect(statuses).toContain(200)
      expect(statuses).toContain(409)

      const batches = await prisma.vendorPayout.findMany({
        where: { bookingIds: { has: b.bookingId }, vendorId: b.vendorId },
      })
      expect(batches).toHaveLength(1)
    })
  })

  testDescribe('concurrent mark-paid requests', () => {
    it('only one concurrent mark-paid wins and the batch is paid exactly once', async () => {
      const b = await makeBooking()
      const created = await createBatch({ vendorId: b.vendorId, bookingIds: [b.bookingId] })
      expect(created.res.status).toBe(200)
      const { payout } = created.json

      const results = await Promise.allSettled([
        markPaid(jsonRequest(`http://localhost/api/admin/payouts/${payout.id}/pay`, { reference: 'MM-RACE-1' }), { params: { id: payout.id } }),
        markPaid(jsonRequest(`http://localhost/api/admin/payouts/${payout.id}/pay`, { reference: 'MM-RACE-2' }), { params: { id: payout.id } }),
        markPaid(jsonRequest(`http://localhost/api/admin/payouts/${payout.id}/pay`, { reference: 'MM-RACE-3' }), { params: { id: payout.id } }),
      ])

      const statuses = results.map((r) => (r.status === 'fulfilled' ? r.value.status : 'rejected'))
      expect(statuses.filter((s) => s === 200)).toHaveLength(1)
      expect(statuses.filter((s) => s === 409)).toHaveLength(2)

      const stored = await prisma.vendorPayout.findUniqueOrThrow({ where: { id: payout.id } })
      expect(stored.status).toBe('PAID')
      expect(['MM-RACE-1', 'MM-RACE-2', 'MM-RACE-3']).toContain(stored.reference)

      const audit = await prisma.auditLog.findMany({ where: { entityId: payout.id, action: 'PAYOUT_STATUS_UPDATED' } })
      expect(audit).toHaveLength(1)
      expect(audit[0].afterData).toMatchObject({ status: 'PAID' })
    })
  })

  testDescribe('eligibility source of truth', () => {
    it('reports the booking as eligible only when it is not already in a batch', async () => {
      const b = await makeBooking()
      const before = await getPayoutEligibleBookings(b.vendorId)
      expect(before.map((b) => b.id)).toContain(b.bookingId)

      const created = await createBatch({ vendorId: b.vendorId, bookingIds: [b.bookingId] })
      expect(created.res.status).toBe(200)

      const after = await getPayoutEligibleBookings(b.vendorId)
      expect(after.map((b) => b.id)).not.toContain(b.bookingId)
    })
  })
})
