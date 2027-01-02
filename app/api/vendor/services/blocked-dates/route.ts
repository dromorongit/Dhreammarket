import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { createAuditLog } from '@/lib/audit-log'
import { createBlockedDateSchema, getBlockedDatesQuerySchema, type CreateBlockedDateInput, type GetBlockedDatesQueryInput } from '@/lib/booking/validation'
import { getVendorContext } from '@/lib/booking/vendor-context'

export const dynamic = 'force-dynamic'

interface AuthSuccess {
  error: null
  status: 200
  payload: { userId: string; role: string }
  store: { id: string }
  service: { id: string; vendorId: string }
}

interface AuthError {
  error: string
  status: number
  payload: null
  store: null
  service: null
}

type AuthResult = AuthSuccess | AuthError

async function verifyVendorAccess(request: NextRequest, serviceId: string): Promise<AuthResult> {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Unauthorized', status: 401, payload: null, store: null, service: null }

  const outcome = await verifyToken(token)
  if (!outcome.authenticated) return { error: 'Forbidden', status: 403, payload: null, store: null, service: null }

  const payload = outcome
  if (payload.role !== 'VENDOR') return { error: 'Forbidden: Only vendors can manage blocked dates', status: 403, payload: null, store: null, service: null }

  const store = await getPrisma().store.findUnique({ where: { userId: payload.userId } })
  if (!store) return { error: 'Store not found', status: 404, payload: null, store: null, service: null }

  const service = await getPrisma().service.findUnique({ where: { id: serviceId } })
  if (!service) return { error: 'Service not found', status: 404, payload: null, store: null, service: null }

  if (service.vendorId !== store.id) return { error: 'Forbidden: Service does not belong to your store', status: 403, payload: null, store: null, service: null }

  return { error: null, status: 200, payload, store, service }
}

function isAuthSuccess(result: AuthResult): result is AuthSuccess {
  return result.error === null
}

export async function GET(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const url = new URL(request.url)
    const query = Object.fromEntries(url.searchParams.entries())

    const parseResult = getBlockedDatesQuerySchema.safeParse(query)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid query parameters', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { serviceId, from, to, page, limit } = parseResult.data

    const authResult = await verifyVendorAccess(request, serviceId)
    if (!isAuthSuccess(authResult)) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const where: Record<string, unknown> = { serviceId }
    if (from || to) {
      where.date = {}
      if (from) where.date = { ...(where.date as Record<string, unknown>), gte: new Date(from) }
      if (to) where.date = { ...(where.date as Record<string, unknown>), lte: new Date(to) }
    }

    const skip = (page - 1) * limit

    const [blockedDates, total] = await Promise.all([
      getPrisma().blockedDate.findMany({
        where,
        skip,
        take: limit,
        orderBy: { date: 'asc' },
      }),
      getPrisma().blockedDate.count({ where }),
    ])

    perf.markPrismaEnd(prismaPerfStart)

    const totalPages = Math.ceil(total / limit)

    const response = NextResponse.json({
      blockedDates,
      pagination: { page, limit, total, totalPages },
    })
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
    response.headers.set('Pragma', 'no-cache')
    perf.log()
    return response
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching blocked dates:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: 'Internal server error', details: errorMessage }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const body = await request.json()
    const { serviceId, ...dateData } = body

    if (!serviceId) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'serviceId is required' }, { status: 400 })
    }

    const parseResult = createBlockedDateSchema.safeParse(dateData)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const authResult = await verifyVendorAccess(request, serviceId)
    if (!isAuthSuccess(authResult)) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const { payload } = authResult

    const date = new Date(parseResult.data.date)
    date.setHours(0, 0, 0, 0)

    const existing = await getPrisma().blockedDate.findFirst({
      where: { serviceId, date },
    })

    if (existing) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Date is already blocked for this service' }, { status: 409 })
    }

    const blockedDate = await getPrisma().blockedDate.create({
      data: {
        serviceId,
        date,
        reason: parseResult.data.reason ?? null,
        isRecurring: parseResult.data.isRecurring ?? false,
      },
    })

    // Cancel unbooked future slots on the blocked date; keep booked ones as conflicts.
    const startOfDay = new Date(date)
    startOfDay.setHours(0, 0, 0, 0)
    const endOfDay = new Date(date)
    endOfDay.setHours(23, 59, 59, 999)

    const slotsOnDate = await getPrisma().bookingSlot.findMany({
      where: {
        serviceId,
        startAt: { gte: startOfDay, lte: endOfDay },
        status: { in: ['AVAILABLE', 'FULLY_BOOKED'] },
      },
      select: { id: true, bookedCount: true },
    })

    const cancelledSlots: string[] = []
    const conflictSlots: string[] = []

    for (const slot of slotsOnDate) {
      if (slot.bookedCount > 0) {
        conflictSlots.push(slot.id)
      } else {
        await getPrisma().bookingSlot.update({
          where: { id: slot.id },
          data: { status: 'CANCELLED' },
        })
        cancelledSlots.push(slot.id)
      }
    }

    await createAuditLog({
      userId: payload.userId,
      userRole: payload.role,
      action: 'BLOCKED_DATE_CREATED',
      entityType: 'BLOCKED_DATE',
      entityId: blockedDate.id,
      afterData: { serviceId, date: date.toISOString(), reason: blockedDate.reason, isRecurring: blockedDate.isRecurring, cancelledSlots, conflictSlots },
      ipAddress: request.headers.get('x-forwarded-for')?.split(',')[0] || request.headers.get('x-real-ip') || null,
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ blockedDate, cancelledSlots, conflictSlots }, { status: 201 })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    if (error instanceof Error && error.message.includes('P2002')) {
      return NextResponse.json({ error: 'Date is already blocked for this service' }, { status: 409 })
    }
    console.error('Error creating blocked date:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: 'Internal server error', details: errorMessage }, { status: 500 })
  }
}