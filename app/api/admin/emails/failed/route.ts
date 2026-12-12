import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { requireAdmin } from '@/lib/adminAuth'
import { retryFailedEmail, NOT_RETRYABLE_ERROR } from '@/lib/email'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: NextRequest) {
  try {
    const adminUser = await requireAdmin()
    if (adminUser instanceof NextResponse) {
      return adminUser
    }

    const prisma = getPrisma()
    const searchParams = request.nextUrl.searchParams
    const status = searchParams.get('status')
    const emailType = searchParams.get('emailType')
    const limit = parseInt(searchParams.get('limit') || '50')
    const offset = parseInt(searchParams.get('offset') || '0')

    const where: any = {}
    if (status) {
      where.status = status
    }
    if (emailType) {
      where.emailType = emailType
    }

    const [failedEmails, total] = await Promise.all([
      prisma.failedEmail.findMany({
        where,
        orderBy: { created_at: 'desc' },
        take: Math.min(limit, 100),
        skip: offset,
        select: {
          id: true,
          recipient_email: true,
          email_type: true,
          status: true,
          attempt_count: true,
          error_message: true,
          created_at: true,
          last_attempt_at: true,
          resolved_at: true,
        },
      }),
      prisma.failedEmail.count({ where }),
    ])

    return NextResponse.json({
      failedEmails,
      total,
      limit,
      offset,
    })
  } catch (error) {
    console.error('List failed emails error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const adminUser = await requireAdmin()
    if (adminUser instanceof NextResponse) {
      return adminUser
    }

    const prisma = getPrisma()
    const body = await request.json().catch(() => ({}))
    const statusFilter = body.status || 'PENDING'

    const where: any = {}
    if (statusFilter) {
      where.status = statusFilter
    }
    // NOT_RETRYABLE rows (one-time codes/links) are never bulk-retried and the
    // status filter can never select them.
    where.NOT = { ...(where.NOT || {}), status: 'NOT_RETRYABLE' }

    const pendingEmails = await prisma.failedEmail.findMany({
      where,
      orderBy: { created_at: 'asc' },
    })

    const results = []
    let successCount = 0
    let failureCount = 0
    let skippedCount = 0
    for (const email of pendingEmails) {
      if (email.status === 'NOT_RETRYABLE') {
        skippedCount++
        results.push({
          id: email.id,
          recipientEmail: email.recipient_email,
          emailType: email.email_type,
          skipped: true,
          success: false,
          error: NOT_RETRYABLE_ERROR,
        })
        continue
      }
      const result = await retryFailedEmail(email)
      results.push({
        id: email.id,
        recipientEmail: email.recipient_email,
        emailType: email.email_type,
        success: result.success,
        error: result.error,
      })
      if (result.success) {
        successCount++
      } else {
        failureCount++
      }
    }

    return NextResponse.json({
      message: `Bulk retry completed. Success: ${successCount}, Failed: ${failureCount}, Skipped: ${skippedCount}`,
      results,
      successCount,
      failureCount,
      skippedCount,
    })
  } catch (error) {
    console.error('Bulk retry failed emails error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
