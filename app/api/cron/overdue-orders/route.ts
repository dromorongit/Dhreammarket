import { NextRequest, NextResponse } from 'next/server'
import * as crypto from 'crypto'
import { isOverdueOrdersEnabled } from '@/lib/feature-flags'
import { createNotification } from '@/lib/notifications'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const BATCH_SIZE = 50

function safeEqual(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a)
    const bufB = Buffer.from(b)
    if (bufA.length !== bufB.length) return false
    return crypto.timingSafeEqual(bufA, bufB)
  } catch {
    return false
  }
}

export async function POST(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret) {
    console.error('[Overdue Orders] CRON_SECRET is not set')
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
  }

  const authHeader = request.headers.get('authorization') || ''
  const token = authHeader.replace('Bearer ', '').trim()
  if (!safeEqual(token, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!isOverdueOrdersEnabled()) {
    return NextResponse.json({ ok: true, skipped: 'flag_off' })
  }

  const prisma = (await import('@/lib/prisma')).getPrisma()
  const now = new Date()

  const overdueOrders = await prisma.order.findMany({
    where: {
      source: 'ONLINE',
      slaDeadline: { lt: now },
      status: { notIn: ['SHIPPED', 'DELIVERED', 'COMPLETED', 'CANCELLED'] },
    },
    include: {
      items: {
        include: {
          product: {
            select: { storeId: true },
          },
        },
      },
    },
    orderBy: { slaDeadline: 'asc' },
    take: BATCH_SIZE,
  })

  const notifiedVendorIds = new Set<string>()
  const notifiedAdminIds = new Set<string>()
  let processed = 0
  let skippedAlreadyNotified = 0

  for (const order of overdueOrders) {
    const alreadyBreached = await prisma.sLADeadlineAudit.findFirst({
      where: {
        orderId: order.id,
        reason: 'breach',
      },
    })
    if (alreadyBreached) {
      skippedAlreadyNotified++
      continue
    }

    const storeIds = new Set<string>()
    for (const item of order.items ?? []) {
      if (item.product?.storeId) storeIds.add(item.product.storeId)
    }

    const vendorUserIds: string[] = []
    for (const storeId of storeIds) {
      const store = await prisma.store.findUnique({
        where: { id: storeId },
        select: { userId: true },
      })
      if (store?.userId) vendorUserIds.push(store.userId)
    }

    const superAdmins = await prisma.user.findMany({
      where: { role: 'SUPER_ADMIN' },
      select: { id: true },
    })

    const orderRef = `#${order.id.slice(-8).toUpperCase()}`
    const title = 'Order SLA deadline breached'
    const message = `Order ${orderRef} (${order.status}) passed its SLA deadline of ${order.slaDeadline?.toISOString() ?? 'unknown'} and has not been shipped, delivered, or cancelled.`

    for (const vendorId of vendorUserIds) {
      if (notifiedVendorIds.has(vendorId)) continue
      notifiedVendorIds.add(vendorId)
      await createNotification(vendorId, 'ORDER_STATUS_UPDATED', title, message).catch(() => {})
    }

    for (const admin of superAdmins) {
      if (notifiedAdminIds.has(admin.id)) continue
      notifiedAdminIds.add(admin.id)
      await createNotification(admin.id, 'ORDER_STATUS_UPDATED', title, message).catch(() => {})
    }

    await prisma.sLADeadlineAudit.create({
      data: {
        orderId: order.id,
        previousDeadline: order.slaDeadline,
        newDeadline: order.slaDeadline,
        dispatchDays: order.slaPolicyDispatchDays ?? null,
        deliveryWindowDays: order.slaPolicyDeliveryWindowDays ?? null,
        source: 'breach',
        reason: 'breach',
        metadata: {
          orderStatus: order.status,
          breachedAt: now.toISOString(),
          vendorUserIds,
          orderRef,
        },
        createdAt: now,
      },
    })

    processed++
  }

  return NextResponse.json({
    ok: true,
    considered: overdueOrders.length,
    processed,
    skippedAlreadyNotified,
    notifiedVendors: notifiedVendorIds.size,
    notifiedAdmins: notifiedAdminIds.size,
  })
}
