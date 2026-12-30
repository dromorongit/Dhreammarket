import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { rateLimit } from '@/lib/rate-limit'
import { createAuditLog } from '@/lib/audit-log'

export const dynamic = 'force-dynamic'

const DEFAULT_SLA_HOURS = 72

function getSlaHours(): number {
  const value = process.env.DISPUTE_SLA_HOURS
  if (value === undefined || value === null || value.trim() === '') return DEFAULT_SLA_HOURS
  const parsed = Number(value.trim())
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SLA_HOURS
}

interface RouteParams {
  params: {}
}

export async function GET(request: NextRequest) {
  const rateLimitCheck = rateLimit('admin-orders')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  try {
    const admin = await requireAdmin()
    if (admin instanceof NextResponse) {
      return admin
    }

    const { searchParams } = new URL(request.url)
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50')))
    const status = searchParams.get('status')
    const age = searchParams.get('age') // 'overdue' | 'open' | 'resolved'
    const skip = (page - 1) * limit

    const where: Record<string, unknown> = {}

    if (status && ['OPEN', 'UNDER_REVIEW', 'RESOLVED_CUSTOMER', 'RESOLVED_VENDOR', 'RESOLVED_SPLIT', 'CLOSED'].includes(status)) {
      where.status = status
    }

    const [disputes, total] = await Promise.all([
      getPrisma().bookingDispute.findMany({
        where,
        skip,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        include: {
          booking: {
            select: {
              id: true,
              status: true,
              totalAmount: true,
              currency: true,
              source: true,
              completedAt: true,
              noShowAt: true,
              disputedAt: true,
              customer: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
              vendor: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
              store: { select: { id: true, name: true, isVerified: true } },
              payments: { select: { id: true, status: true, amount: true, currency: true, paystackRef: true, refundedAmount: true, unapplied: true } },
            },
          },
          evidence: { select: { id: true, url: true, fileName: true, createdAt: true } },
        },
      }),
      getPrisma().bookingDispute.count({ where }),
    ])

    const slaHours = getSlaHours()
    const slaMs = slaHours * 60 * 60 * 1000
    const now = Date.now()

    const results = disputes.map((dispute) => {
      const created = new Date(dispute.createdAt).getTime()
      const ageHours = (now - created) / (1000 * 60 * 60)
      const overdue = !['RESOLVED_CUSTOMER', 'RESOLVED_VENDOR', 'RESOLVED_SPLIT', 'CLOSED'].includes(dispute.status) && ageHours > slaHours

      return {
        id: dispute.id,
        status: dispute.status,
        reason: dispute.reason,
        overdue,
        slaHours,
        ageHours: Math.round(ageHours * 10) / 10,
        createdAt: dispute.createdAt,
        updatedAt: dispute.updatedAt,
        resolvedAt: dispute.resolvedAt,
        evidenceCount: dispute.evidence.length,
        booking: dispute.booking,
      }
    })

    await createAuditLog({
      userId: admin.userId,
      userRole: admin.role,
      action: 'SUPPORT_TICKET_UPDATED',
      entityType: 'BOOKING',
      afterData: { action: 'list_disputes', filter: { status, age }, count: results.length },
    })

    return NextResponse.json({
      disputes: results,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      slaHours,
    })
  } catch (error) {
    console.error('Admin disputes list error:', error)
    return NextResponse.json({ error: 'Failed to fetch disputes' }, { status: 500 })
  }
}
