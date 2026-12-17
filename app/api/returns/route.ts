import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { isReturnsFlowEnabled } from '@/lib/feature-flags'
import { openReturns } from '@/lib/returns/return-service'

export const dynamic = 'force-dynamic'

const ALLOWED_REASONS = new Set(['NOT_AS_DESCRIBED', 'DAMAGED', 'WRONG_ITEM', 'NOT_RECEIVED', 'CHANGE_OF_MIND', 'OTHER'])

function unauth() {
  const response = NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  response.cookies.set('token', '', { expires: new Date(0), path: '/' })
  return response
}

export async function POST(request: NextRequest) {
  if (!isReturnsFlowEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const token = request.cookies.get('token')?.value
  if (!token) return unauth()
  const outcome = await verifyToken(token)
  if (!outcome.authenticated) return unauth()
  const payload = outcome
  if (payload.role !== 'CUSTOMER') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const allowed = new Set(['orderItemId', 'orderItemIds', 'reason', 'quantity', 'amounts', 'attachments'])
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) {
      return NextResponse.json({ error: `Unknown field: ${key}` }, { status: 400 })
    }
  }

  const rawIds = body.orderItemIds
  let orderItemIds: string[]
  if (Array.isArray(rawIds) && rawIds.length > 0) {
    orderItemIds = rawIds.filter((id: unknown) => typeof id === 'string').map((id: string) => id.trim())
  } else if (typeof body.orderItemId === 'string' && body.orderItemId.trim()) {
    orderItemIds = [body.orderItemId.trim()]
  } else {
    return NextResponse.json({ error: 'orderItemId is required' }, { status: 400 })
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim().toUpperCase() : 'OTHER'
  if (!ALLOWED_REASONS.has(reason)) {
    return NextResponse.json({ error: 'Invalid reason' }, { status: 400 })
  }

  // Several items need a separate amount per item; one amount must not be
  // copied to every case. A single item may omit amounts and take its share
  // of what was paid.
  const rawAmounts = body.amounts
  let amounts: Record<string, unknown> | undefined
  if (rawAmounts !== undefined && rawAmounts !== null) {
    if (Array.isArray(rawAmounts) || typeof rawAmounts !== 'object') {
      return NextResponse.json({ error: 'amounts must be an object mapping order item IDs to amounts' }, { status: 400 })
    }
    amounts = rawAmounts as Record<string, unknown>
    for (const id of Object.keys(amounts)) {
      if (!orderItemIds.includes(id)) {
        return NextResponse.json({ error: `Amount given for unknown item ${id}` }, { status: 400 })
      }
    }
  }
  if (orderItemIds.length > 1 && !amounts) {
    return NextResponse.json({ error: 'Provide a separate amount for each item (amounts)' }, { status: 400 })
  }

  const quantity = body.quantity !== undefined ? Number(body.quantity) : undefined
  if (quantity !== undefined && (!Number.isInteger(quantity) || quantity < 1)) {
    return NextResponse.json({ error: 'Invalid quantity' }, { status: 400 })
  }

  // Validate every item belongs to the logged-in buyer before opening any case.
  const items = await getPrisma().orderItem.findMany({
    where: { id: { in: orderItemIds } },
    select: { id: true, order: { select: { userId: true } } },
  })
  const foundIds = new Set(items.map((i: any) => i.id))
  const missing = orderItemIds.filter((id: string) => !foundIds.has(id))
  if (missing.length > 0) {
    return NextResponse.json({ error: 'Order item not found or access denied' }, { status: 404 })
  }
  const notOwned = items.filter((i: any) => i.order?.userId !== payload.userId)
  if (notOwned.length > 0) {
    return NextResponse.json({ error: 'Order item not found or access denied' }, { status: 404 })
  }

  try {
    const results = await openReturns(getPrisma(), {
      customerId: payload.userId,
      orderItemIds,
      reason,
      quantity,
      amounts: amounts as any,
      attachments: Array.isArray(body.attachments) ? (body.attachments as any) : undefined,
    })
    return NextResponse.json({ returnRequests: results }, { status: 201 })
  } catch (error: any) {
    if (error && typeof error.status === 'number') {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    return NextResponse.json({ error: 'Failed to open return' }, { status: 500 })
  }
}

export async function GET(request: NextRequest) {
  if (!isReturnsFlowEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const token = request.cookies.get('token')?.value
  if (!token) return unauth()
  const outcome = await verifyToken(token)
  if (!outcome.authenticated) return unauth()
  const payload = outcome
  if (payload.role !== 'CUSTOMER') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const requests = await getPrisma().returnRequest.findMany({
    where: { customerId: payload.userId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      status: true,
      reason: true,
      quantity: true,
      escalationDeadline: true,
      createdAt: true,
      updatedAt: true,
      orderItemId: true,
    },
  })
  return NextResponse.json({ returnRequests: requests })
}