import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const prismaMocks = vi.hoisted(() => ({
  failedEmailFindMany: vi.fn(),
  failedEmailCount: vi.fn(),
}))
const retryMocks = vi.hoisted(() => ({
  retryFailedEmail: vi.fn(),
}))
const mockedNotRetryableError = vi.hoisted(() => 'This email contains a one-time code or link and cannot be resent. Ask the customer to request a new one.')

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    failedEmail: {
      findMany: prismaMocks.failedEmailFindMany,
      count: prismaMocks.failedEmailCount,
    },
  }),
}))
vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: () => Promise.resolve({ id: 'admin_1', email: 'admin@example.test' }),
}))
vi.mock('@/lib/email', () => ({
  retryFailedEmail: retryMocks.retryFailedEmail,
  NOT_RETRYABLE_ERROR: mockedNotRetryableError,
}))

import { GET, POST } from '@/app/api/admin/emails/failed/route'
import { NOT_RETRYABLE_ERROR } from '@/lib/email'

beforeEach(() => {
  vi.clearAllMocks()
  prismaMocks.failedEmailFindMany.mockResolvedValue([])
  prismaMocks.failedEmailCount.mockResolvedValue(0)
  retryMocks.retryFailedEmail.mockResolvedValue({ success: true })
})

function request(url: string, init: ConstructorParameters<typeof NextRequest>[1] = undefined) {
  return new NextRequest(url, init)
}

describe('GET /api/admin/emails/failed', () => {
  it('selects only safe columns and never returns payload', async () => {
    const rows = [
      {
        id: 'fe_1',
        recipient_email: 'a@example.test',
        email_type: 'ORDER_CONFIRMATION',
        status: 'PENDING',
        attempt_count: 1,
        error_message: 'smtp error',
        created_at: new Date('2026-01-01'),
        last_attempt_at: new Date('2026-01-01'),
        resolved_at: null,
      },
    ]
    prismaMocks.failedEmailFindMany.mockResolvedValue(rows)
    prismaMocks.failedEmailCount.mockResolvedValue(1)

    const res = await GET(request('http://localhost:3000/api/admin/emails/failed?status=PENDING&limit=10&offset=0'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.total).toBe(1)
    expect(body.failedEmails).toHaveLength(1)
    expect(body.failedEmails[0]).not.toHaveProperty('payload')

    const callArg = prismaMocks.failedEmailFindMany.mock.calls[0][0]
    expect(callArg.select).toEqual({
      id: true,
      recipient_email: true,
      email_type: true,
      status: true,
      attempt_count: true,
      error_message: true,
      created_at: true,
      last_attempt_at: true,
      resolved_at: true,
    })
    expect(callArg.select.payload).toBeUndefined()
  })
})

describe('POST /api/admin/emails/failed (bulk retry)', () => {
  it('skips NOT_RETRYABLE rows, sends nothing for them, reports them as skipped', async () => {
    const notRetryableRow = {
      id: 'fe_secret',
      recipient_email: 'user@example.test',
      email_type: 'EMAIL_VERIFICATION',
      status: 'NOT_RETRYABLE',
    }
    const pendingRow = {
      id: 'fe_pending',
      recipient_email: 'customer@example.test',
      email_type: 'ORDER_CONFIRMATION',
      status: 'PENDING',
    }
    prismaMocks.failedEmailFindMany.mockResolvedValue([notRetryableRow, pendingRow])

    const res = await POST(request('http://localhost:3000/api/admin/emails/failed', {
      method: 'POST',
      body: JSON.stringify({ status: 'PENDING' }),
    }))
    expect(res.status).toBe(200)
    const body = await res.json()

    // retryFailedEmail is invoked only for the retryable row, never the secret one.
    expect(retryMocks.retryFailedEmail).toHaveBeenCalledTimes(1)
    expect(retryMocks.retryFailedEmail).toHaveBeenCalledWith(pendingRow)

    expect(body.skippedCount).toBe(1)
    expect(body.successCount).toBe(1)
    expect(body.failureCount).toBe(0)

    const skipped = body.results.find((r: any) => r.id === 'fe_secret')
    expect(skipped.skipped).toBe(true)
    expect(skipped.success).toBe(false)
    expect(skipped.error).toBe(mockedNotRetryableError)
    const retried = body.results.find((r: any) => r.id === 'fe_pending')
    expect(retried.skipped).toBeUndefined()
    expect(retried.success).toBe(true)
  })

  it('bulk status filter cannot select NOT_RETRYABLE rows', async () => {
    prismaMocks.failedEmailFindMany.mockResolvedValue([])

    await POST(request('http://localhost:3000/api/admin/emails/failed', {
      method: 'POST',
      body: JSON.stringify({ status: 'NOT_RETRYABLE' }),
    }))

    const callArg = prismaMocks.failedEmailFindMany.mock.calls[0][0]
    expect(callArg.where.NOT.status).toBe('NOT_RETRYABLE')
  })
})
