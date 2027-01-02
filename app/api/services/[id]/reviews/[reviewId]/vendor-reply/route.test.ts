import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/services/[id]/reviews/[reviewId]/vendor-reply/route'

const serviceReviewFindUnique = vi.fn()
const serviceReviewUpdateMany = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    serviceReview: { findUnique: serviceReviewFindUnique, updateMany: serviceReviewUpdateMany },
  }),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/sanitize', () => ({
  sanitizeUserContent: (message: string) => message,
}))

import { verifyToken } from '@/lib/auth-middleware'

vi.mock('next/server', () => ({
  NextRequest: class {
    cookies = { get: () => ({ value: 'token' }) }
    constructor(_url: string, init?: { body?: string }) {
      this.body = init?.body ?? '{}'
    }
    async json() {
      return JSON.parse(this.body)
    }
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
      cookies: { set: () => {} },
    }),
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(verifyToken).mockResolvedValue({ authenticated: true, userId: 'vendor_1', role: 'VENDOR' } as any)
})

function buildRequest(token = 'token', body = { message: 'Thanks for the feedback' }): NextRequest {
  return new NextRequest('http://localhost/api/services/service_1/reviews/review_1/vendor-reply', {
    method: 'POST',
    headers: { cookie: `token=${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  } as any)
}

describe('Vendor service review reply API', () => {
  it('returns 401 when no token', async () => {
    vi.mocked(verifyToken).mockResolvedValue({ authenticated: false, userId: '', role: 'CUSTOMER' } as any)
    const request = buildRequest('')
    const response = await POST(request, { params: { id: 'service_1', reviewId: 'review_1' } })
    expect(response.status).toBe(401)
  })

  it('returns 403 for a customer', async () => {
    vi.mocked(verifyToken).mockResolvedValue({ authenticated: true, userId: 'customer_1', role: 'CUSTOMER' } as any)
    const response = await POST(buildRequest(), { params: { id: 'service_1', reviewId: 'review_1' } })
    expect(response.status).toBe(403)
  })

  it('returns 403 when vendor does not own the service (ownership check)', async () => {
    serviceReviewFindUnique.mockResolvedValue({
      id: 'review_1',
      vendorReply: null,
      service: { vendorId: 'other_vendor' },
    })
    const response = await POST(buildRequest(), { params: { id: 'service_1', reviewId: 'review_1' } })
    expect(response.status).toBe(403)
    expect(serviceReviewUpdateMany).not.toHaveBeenCalled()
  })

  it('allows the vendor who owns the service to reply once', async () => {
    serviceReviewFindUnique.mockResolvedValue({
      id: 'review_1',
      vendorReply: null,
      service: { vendorId: 'vendor_1' },
    })
    serviceReviewUpdateMany.mockResolvedValue({ count: 1 })

    const response = await POST(buildRequest(), { params: { id: 'service_1', reviewId: 'review_1' } })
    const body = await response.json()

    expect(response.status).toBe(201)
    expect(body.reply.vendorReply).toBe('Thanks for the feedback')
    expect(body.reply.vendorRepliedBy).toBe('vendor_1')
    expect(serviceReviewUpdateMany).toHaveBeenCalledWith({
      where: { id: 'review_1', vendorReply: null },
      data: {
        vendorReply: 'Thanks for the feedback',
        vendorRepliedAt: expect.any(Date),
        vendorRepliedBy: 'vendor_1',
      },
    })
  })

  it('refuses a second reply when vendorReply is already set', async () => {
    serviceReviewFindUnique.mockResolvedValue({
      id: 'review_1',
      vendorReply: null,
      service: { vendorId: 'vendor_1' },
    })
    serviceReviewUpdateMany.mockResolvedValue({ count: 0 })

    const response = await POST(buildRequest(), { params: { id: 'service_1', reviewId: 'review_1' } })
    const body = await response.json()

    expect(response.status).toBe(409)
    expect(body.error).toMatch(/only reply to this review once/)
    expect(serviceReviewUpdateMany).toHaveBeenCalledWith({
      where: { id: 'review_1', vendorReply: null },
      data: expect.anything(),
    })
  })

  it('allows a super admin to reply to any service review', async () => {
    vi.mocked(verifyToken).mockResolvedValue({ authenticated: true, userId: 'admin_1', role: 'SUPER_ADMIN' } as any)
    serviceReviewFindUnique.mockResolvedValue({
      id: 'review_1',
      vendorReply: null,
      service: { vendorId: 'other_vendor' },
    })
    serviceReviewUpdateMany.mockResolvedValue({ count: 1 })

    const response = await POST(buildRequest(), { params: { id: 'service_1', reviewId: 'review_1' } })
    expect(response.status).toBe(201)
  })

  it('returns 404 when review not found', async () => {
    serviceReviewFindUnique.mockResolvedValue(null)
    const response = await POST(buildRequest(), { params: { id: 'service_1', reviewId: 'missing' } })
    expect(response.status).toBe(404)
  })

  it('handles concurrent replies: exactly one succeeds (atomic reply-once)', async () => {
    serviceReviewUpdateMany.mockReset()
    let updateCalls = 0
    serviceReviewUpdateMany.mockImplementation(async () => {
      updateCalls += 1
      return { count: updateCalls === 1 ? 1 : 0 }
    })
    serviceReviewFindUnique.mockResolvedValue({
      id: 'review_1',
      vendorReply: null,
      service: { vendorId: 'vendor_1' },
    })

    const [first, second] = await Promise.all([
      POST(buildRequest(), { params: { id: 'service_1', reviewId: 'review_1' } }),
      POST(buildRequest(), { params: { id: 'service_1', reviewId: 'review_1' } }),
    ])

    const statuses = [first.status, second.status].sort()
    expect(statuses).toEqual([201, 409])
    expect(serviceReviewUpdateMany).toHaveBeenCalledTimes(2)
  })
})
