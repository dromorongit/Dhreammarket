import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { createAuditLog } from '@/lib/audit-log'
import { updateAvailabilityRuleSchema, type UpdateAvailabilityRuleInput } from '@/lib/booking/validation'
import { cancelUncoveredSlots } from '@/lib/booking/slot-generator'

export const dynamic = 'force-dynamic'

interface RouteParams {
  params: { id: string }
}

interface AuthSuccess {
  error: null
  status: 200
  payload: { userId: string; role: string }
  rule: { id: string; serviceId: string; dayOfWeek: number; startTime: string; endTime: string; isActive: boolean; service: { vendorId: string } }
}

interface AuthError {
  error: string
  status: number
  payload: null
  rule: null
}

type AuthResult = AuthSuccess | AuthError

async function verifyVendorAccessForRule(request: NextRequest, ruleId: string): Promise<AuthResult> {
  const token = request.cookies.get('token')?.value
  if (!token) return { error: 'Unauthorized', status: 401, payload: null, rule: null }

  const outcome = await verifyToken(token)
  if (!outcome.authenticated) return { error: 'Forbidden', status: 403, payload: null, rule: null }

  const payload = outcome
  if (payload.role !== 'VENDOR') return { error: 'Forbidden: Only vendors can manage availability rules', status: 403, payload: null, rule: null }

  const store = await getPrisma().store.findUnique({ where: { userId: payload.userId } })
  if (!store) return { error: 'Store not found', status: 404, payload: null, rule: null }

  const rule = await getPrisma().availabilityRule.findUnique({
    where: { id: ruleId },
    include: { service: { select: { vendorId: true } } },
  })

  if (!rule) return { error: 'Availability rule not found', status: 404, payload: null, rule: null }

  if (rule.service.vendorId !== store.id) return { error: 'Forbidden: Rule does not belong to your store', status: 403, payload: null, rule: null }

  return { error: null, status: 200, payload, rule }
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

    const parseResult = updateAvailabilityRuleSchema.safeParse(body)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const authResult = await verifyVendorAccessForRule(request, id)
    if (!isAuthSuccess(authResult)) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const { payload, rule } = authResult

    if (parseResult.data.dayOfWeek !== undefined || parseResult.data.startTime !== undefined || parseResult.data.endTime !== undefined) {
      const dayOfWeek = parseResult.data.dayOfWeek ?? rule.dayOfWeek
      const startTime = parseResult.data.startTime ?? rule.startTime
      const endTime = parseResult.data.endTime ?? rule.endTime

      const existingOverlap = await getPrisma().availabilityRule.findFirst({
        where: {
          serviceId: rule.serviceId,
          dayOfWeek,
          id: { not: id },
          OR: [{ startTime: { lt: endTime }, endTime: { gt: startTime } }],
        },
      })

      if (existingOverlap) {
        perf.markPrismaEnd(prismaPerfStart)
        perf.log()
        return NextResponse.json({ error: 'Updated rule would overlap with an existing rule for this day' }, { status: 400 })
      }
    }

    const updateData: Partial<{
      dayOfWeek: number
      startTime: string
      endTime: string
      isActive: boolean
    }> = {}

    if (parseResult.data.dayOfWeek !== undefined) updateData.dayOfWeek = parseResult.data.dayOfWeek
    if (parseResult.data.startTime !== undefined) updateData.startTime = parseResult.data.startTime
    if (parseResult.data.endTime !== undefined) updateData.endTime = parseResult.data.endTime
    if (parseResult.data.isActive !== undefined) updateData.isActive = parseResult.data.isActive

    const updatedRule = await getPrisma().availabilityRule.update({
      where: { id },
      data: updateData,
    })

    const coverage = await cancelUncoveredSlots(updatedRule.serviceId, perf)

    await createAuditLog({
      userId: payload.userId,
      userRole: payload.role,
      action: 'AVAILABILITY_RULE_UPDATED',
      entityType: 'AVAILABILITY_RULE',
      entityId: id,
      beforeData: { dayOfWeek: rule.dayOfWeek, startTime: rule.startTime, endTime: rule.endTime, isActive: rule.isActive },
      afterData: { ...updateData, cancelledSlots: coverage.cancelledSlots, conflictSlots: coverage.conflictSlots },
      ipAddress: request.headers.get('x-forwarded-for')?.split(',')[0] || request.headers.get('x-real-ip') || null,
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ rule: updatedRule, cancelledSlots: coverage.cancelledSlots, conflictSlots: coverage.conflictSlots })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    if (error instanceof Error && error.message.includes('P2002')) {
      return NextResponse.json({ error: 'Availability rule already exists for this time slot' }, { status: 409 })
    }
    console.error('Error updating availability rule:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: 'Internal server error', details: errorMessage }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params

    const authResult = await verifyVendorAccessForRule(request, id)
    if (!isAuthSuccess(authResult)) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const { payload, rule } = authResult

    const serviceId = rule.serviceId

    await getPrisma().availabilityRule.delete({ where: { id } })

    const coverage = await cancelUncoveredSlots(serviceId, perf)

    await createAuditLog({
      userId: payload.userId,
      userRole: payload.role,
      action: 'AVAILABILITY_RULE_DELETED',
      entityType: 'AVAILABILITY_RULE',
      entityId: id,
      beforeData: { dayOfWeek: rule.dayOfWeek, startTime: rule.startTime, endTime: rule.endTime, isActive: rule.isActive, cancelledSlots: coverage.cancelledSlots, conflictSlots: coverage.conflictSlots },
      ipAddress: request.headers.get('x-forwarded-for')?.split(',')[0] || request.headers.get('x-real-ip') || null,
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ success: true, cancelledSlots: coverage.cancelledSlots, conflictSlots: coverage.conflictSlots })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error deleting availability rule:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: 'Internal server error', details: errorMessage }, { status: 500 })
  }
}