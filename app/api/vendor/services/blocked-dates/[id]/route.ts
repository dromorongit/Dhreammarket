import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { createAuditLog } from '@/lib/audit-log'
import { updateBlockedDateSchema, type UpdateBlockedDateInput } from '@/lib/booking/validation'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string }
}

interface AuthSuccess {
  error: null
  status: 200
  payload: { userId: string; role: string }
  blockedDate: { id: string; serviceId: string; date: Date; reason: string | null; isRecurring: boolean; service: { vendorId: string } }
}

interface AuthError {
  error: string
  status: number
  payload: null
  blockedDate: null
}

type AuthResult = AuthSuccess | AuthError

async function verifyVendorAccessForBlockedDate(request: NextRequest, blockedDateId: string): Promise<AuthResult> {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Unauthorized', status: 401, payload: null, blockedDate: null }

  const outcome = await verifyToken(token)
  if (!outcome.authenticated) return { error: 'Forbidden', status: 403, payload: null, blockedDate: null }

  const payload = outcome
  if (payload.role !== 'VENDOR') return { error: 'Forbidden: Only vendors can manage blocked dates', status: 403, payload: null, blockedDate: null }

  const store = await getPrisma().store.findUnique({ where: { userId: payload.userId } })
  if (!store) return { error: 'Store not found', status: 404, payload: null, blockedDate: null }

  const blockedDate = await getPrisma().blockedDate.findUnique({
    where: { id: blockedDateId },
    include: { service: { select: { vendorId: true } } },
  })

  if (!blockedDate) return { error: 'Blocked date not found', status: 404, payload: null, blockedDate: null }

  if (blockedDate.service.vendorId !== store.id) return { error: 'Forbidden: Blocked date does not belong to your store', status: 403, payload: null, blockedDate: null }

  return { error: null, status: 200, payload, blockedDate }
}

function isAuthSuccess(result: AuthResult): result is AuthSuccess {
  return result.error === null
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params
    const body = await request.json()

    const parseResult = updateBlockedDateSchema.safeParse(body)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const authResult = await verifyVendorAccessForBlockedDate(request, id)
    if (!isAuthSuccess(authResult)) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const { payload, blockedDate } = authResult

    const updateData: Partial<{
      date: Date
      reason: string | null
      isRecurring: boolean
    }> = {}

    if (parseResult.data.date !== undefined) {
      const date = new Date(parseResult.data.date)
      date.setHours(0, 0, 0, 0)
      updateData.date = date
    }
    if (parseResult.data.reason !== undefined) updateData.reason = parseResult.data.reason
    if (parseResult.data.isRecurring !== undefined) updateData.isRecurring = parseResult.data.isRecurring

    if (updateData.date) {
      const existing = await getPrisma().blockedDate.findFirst({
        where: { serviceId: blockedDate.serviceId, date: updateData.date, id: { not: id } },
      })
      if (existing) {
        perf.markPrismaEnd(prismaPerfStart)
        perf.log()
        return NextResponse.json({ error: 'Date is already blocked for this service' }, { status: 409 })
      }
    }

    const updatedBlockedDate = await getPrisma().blockedDate.update({
      where: { id },
      data: updateData,
    })

    await createAuditLog({
      userId: payload.userId,
      userRole: payload.role,
      action: 'BLOCKED_DATE_UPDATED',
      entityType: 'BLOCKED_DATE',
      entityId: id,
      beforeData: { date: blockedDate.date.toISOString(), reason: blockedDate.reason, isRecurring: blockedDate.isRecurring },
      afterData: updateData,
      ipAddress: request.headers.get('x-forwarded-for')?.split(',')[0] || request.headers.get('x-real-ip') || null,
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ blockedDate: updatedBlockedDate })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    if (error instanceof Error && error.message.includes('P2002')) {
      return NextResponse.json({ error: 'Date is already blocked for this service' }, { status: 409 })
    }
    console.error('Error updating blocked date:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: 'Internal server error', details: errorMessage }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params

    const authResult = await verifyVendorAccessForBlockedDate(request, id)
    if (!isAuthSuccess(authResult)) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const { payload, blockedDate } = authResult

    await getPrisma().blockedDate.delete({ where: { id } })

    await createAuditLog({
      userId: payload.userId,
      userRole: payload.role,
      action: 'BLOCKED_DATE_DELETED',
      entityType: 'BLOCKED_DATE',
      entityId: id,
      beforeData: { date: blockedDate.date.toISOString(), reason: blockedDate.reason, isRecurring: blockedDate.isRecurring },
      ipAddress: request.headers.get('x-forwarded-for')?.split(',')[0] || request.headers.get('x-real-ip') || null,
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ success: true })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error deleting blocked date:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: 'Internal server error', details: errorMessage }, { status: 500 })
  }
}