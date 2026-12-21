import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { createAuditLog } from '@/lib/audit-log'
import {
  createAvailabilityRuleSchema,
  updateAvailabilityRuleSchema,
  getAvailabilityRulesQuerySchema,
  type CreateAvailabilityRuleInput,
  type UpdateAvailabilityRuleInput,
  type GetAvailabilityRulesQueryInput,
} from '@/lib/booking/validation'
import { cancelUncoveredSlots } from '@/lib/booking/slot-generator'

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
  if (payload.role !== 'VENDOR') return { error: 'Forbidden: Only vendors can manage availability rules', status: 403, payload: null, store: null, service: null }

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

    const parseResult = getAvailabilityRulesQuerySchema.safeParse(query)
    if (!parseResult.success) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Invalid query parameters', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { serviceId, page, limit } = parseResult.data

    const authResult = await verifyVendorAccess(request, serviceId)
    if (authResult.error) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: authResult.error }, { status: authResult.status })
    }

    const skip = (page - 1) * limit

    const [rules, total] = await Promise.all([
      getPrisma().availabilityRule.findMany({
        where: { serviceId },
        skip,
        take: limit,
        orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
      }),
      getPrisma().availabilityRule.count({ where: { serviceId } }),
    ])

    perf.markPrismaEnd(prismaPerfStart)

    const totalPages = Math.ceil(total / limit)

    const response = NextResponse.json({
      rules,
      pagination: { page, limit, total, totalPages },
    })
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
    response.headers.set('Pragma', 'no-cache')
    perf.log()
    return response
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching availability rules:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: 'Internal server error', details: errorMessage }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const body = await request.json()
    const { serviceId, ...ruleData } = body

    if (!serviceId) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'serviceId is required' }, { status: 400 })
    }

    const parseResult = createAvailabilityRuleSchema.safeParse(ruleData)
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

    const existingOverlap = await getPrisma().availabilityRule.findFirst({
      where: {
        serviceId,
        dayOfWeek: parseResult.data.dayOfWeek,
        OR: [
          { startTime: { lt: parseResult.data.endTime }, endTime: { gt: parseResult.data.startTime } },
        ],
      },
    })

    if (existingOverlap) {
      perf.markPrismaEnd(prismaPerfStart)
      perf.log()
      return NextResponse.json({ error: 'Availability rule overlaps with an existing rule for this day' }, { status: 400 })
    }

    const rule = await getPrisma().availabilityRule.create({
      data: {
        serviceId,
        dayOfWeek: parseResult.data.dayOfWeek,
        startTime: parseResult.data.startTime,
        endTime: parseResult.data.endTime,
        isActive: true,
      },
    })

    const coverage = await cancelUncoveredSlots(serviceId, perf)

    await createAuditLog({
      userId: payload.userId,
      userRole: payload.role,
      action: 'AVAILABILITY_RULE_CREATED',
      entityType: 'AVAILABILITY_RULE',
      entityId: rule.id,
      afterData: { serviceId, dayOfWeek: rule.dayOfWeek, startTime: rule.startTime, endTime: rule.endTime, cancelledSlots: coverage.cancelledSlots, conflictSlots: coverage.conflictSlots },
      ipAddress: request.headers.get('x-forwarded-for')?.split(',')[0] || request.headers.get('x-real-ip') || null,
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ rule, cancelledSlots: coverage.cancelledSlots, conflictSlots: coverage.conflictSlots }, { status: 201 })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    if (error instanceof Error && error.message.includes('P2002')) {
      return NextResponse.json({ error: 'Availability rule already exists for this time slot' }, { status: 409 })
    }
    console.error('Error creating availability rule:', error)
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    return NextResponse.json({ error: 'Internal server error', details: errorMessage }, { status: 500 })
  }
}