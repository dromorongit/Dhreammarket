import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const prismaMocks = vi.hoisted(() => ({
  failedEmailFindUnique: vi.fn(),
}))
const retryMocks = vi.hoisted(() => ({
  retryFailedEmail: vi.fn(),
}))
const mockedNotRetryableError = vi.hoisted(() => 'This email contains a one-time code or link and cannot be resent. Ask the customer to request a new one.')

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    failedEmail: { findUnique: prismaMocks.failedEmailFindUnique },
  }),
}))
vi.mock('@/lib/adminAuth', () => ({
  requireAdmin: () => Promise.resolve({ id: 'admin_1', email: 'admin@example.test' }),
}))
vi.mock('@/lib/email', () => ({
  retryFailedEmail: retryMocks.retryFailedEmail,
  NOT_RETRYABLE_ERROR: mockedNotRetryableError,
}))

import { POST } from '@/app/api/admin/emails/failed/[id]/retry/route'
import { NOT_RETRYABLE_ERROR } from '@/lib/email'

beforeEach(() => {
  vi.clearAllMocks()
  retryMocks.retryFailedEmail.mockResolvedValue({ success: true })
})

function request(id: string) {
  return new NextRequest(`http://localhost:3000/api/admin/emails/failed/${id}/retry`, { method: 'POST' })
}

describe('POST /api/admin/emails/failed/[id]/retry', () => {
  it('returns 409 and sends nothing for a NOT_RETRYABLE row', async () => {
    prismaMocks.failedEmailFindUnique.mockResolvedValue({
      id: 'fe_secret',
      recipient_email: 'user@example.test',
      email_type: 'EMAIL_VERIFICATION',
      payload: { redacted: true },
      status: 'NOT_RETRYABLE',
    })

    const res = await POST(request('fe_secret'), { params: { id: 'fe_secret' } })
    expect(res.status).toBe(409)

    const body = await res.json()
    expect(body.success).toBe(false)
    expect(body.error).toBe(mockedNotRetryableError)
    expect(body.error).toBe(NOT_RETRYABLE_ERROR)

    // Never sent, never retried.
    expect(retryMocks.retryFailedEmail).not.toHaveBeenCalled()
  })

  it('retries a normal PENDING row and returns 200', async () => {
    prismaMocks.failedEmailFindUnique.mockResolvedValue({
      id: 'fe_pending',
      recipient_email: 'customer@example.test',
      email_type: 'ORDER_CONFIRMATION',
      payload: { to: 'customer@example.test', subject: 'x', htmlContent: '<p>hi</p>' },
      attempt_count: 1,
      status: 'PENDING',
    })
    retryMocks.retryFailedEmail.mockResolvedValue({ success: true })

    const res = await POST(request('fe_pending'), { params: { id: 'fe_pending' } })
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.success).toBe(true)
    expect(retryMocks.retryFailedEmail).toHaveBeenCalledTimes(1)
    expect(retryMocks.retryFailedEmail).toHaveBeenCalledWith(expect.objectContaining({ id: 'fe_pending' }))
  })

  it('returns 404 when the row does not exist', async () => {
    prismaMocks.failedEmailFindUnique.mockResolvedValue(null)

    const res = await POST(request('missing'), { params: { id: 'missing' } })
    expect(res.status).toBe(404)
  })
})
