import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => (request: any) => ({ success: true })),
  resetRateLimitStore: vi.fn(() => {}),
}))

vi.mock('@/lib/feature-flags', () => ({
  getDisputeWindowHours: vi.fn(() => 48),
  getDisputeResponseHours: vi.fn(() => 48),
}))

import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit, resetRateLimitStore } from '@/lib/rate-limit'
import { getDisputeWindowHours } from '@/lib/feature-flags'

const mockGetPrisma = vi.mocked(getPrisma)
const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockGetDisputeWindowHours = vi.mocked(getDisputeWindowHours)

function buildMockPrisma(booking: any) {
  return {
    booking: {
      findUnique: vi.fn(async () => booking),
    },
  }
}

function requestWith(token: string | null) {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url: 'http://localhost/api/bookings/booking-1/dispute-status',
    method: 'GET',
  } as any
}

const routeParams = { params: { id: 'booking-1' } }

const now = new Date('2026-12-21T12:00:00Z')
const completedAt = new Date(now.getTime() - 24 * 60 * 60 * 1000)

function buildBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    customerId: 'customer-1',
    vendorId: 'vendor-1',
    status: 'COMPLETED',
    source: 'ONLINE',
    completedAt,
    noShowAt: null,
    totalAmount: 100,
    currency: 'GHS',
    disputedAt: null,
    dispute: null,
    payments: [],
    slot: { service: { title: 'Test Service' } },
    ...overrides,
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  rateLimitMock.mockReturnValue(() => ({ success: true }))
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  mockGetDisputeWindowHours.mockReturnValue(48)
  vi.useFakeTimers().setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /api/bookings/[id]/dispute-status', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const { GET } = await import('@/app/api/bookings/[id]/dispute-status/route')
    const res = await GET(requestWith(null), routeParams)
    expect(res.status).toBe(401)
  })

  it('403 when not a party to the booking', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'stranger', role: 'CUSTOMER' })
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking()))
    const { GET } = await import('@/app/api/bookings/[id]/dispute-status/route')
    const res = await GET(requestWith('tok'), routeParams)
    expect(res.status).toBe(403)
  })

  it('404 when booking not found', async () => {
    mockGetPrisma.mockReturnValue({ booking: { findUnique: vi.fn(async () => null) } } as any)
    const { GET } = await import('@/app/api/bookings/[id]/dispute-status/route')
    const res = await GET(requestWith('tok'), routeParams)
    expect(res.status).toBe(404)
  })

  it('reports canOpenDispute true with time remaining within the window', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking()))
    const { GET } = await import('@/app/api/bookings/[id]/dispute-status/route')
    const res = await GET(requestWith('tok'), routeParams)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.canOpenDispute).toBe(true)
    expect(body.timeRemainingMs).toBeGreaterThan(0)
    expect(body.windowHours).toBe(48)
    expect(body.status).toBe('CAN_OPEN')
    expect(body.nextSteps).toContain('report a problem')
  })

  it('reports canOpenDispute false outside the window (window edge)', async () => {
    const old = new Date(now.getTime() - 49 * 60 * 60 * 1000)
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking({ completedAt: old })))
    const { GET } = await import('@/app/api/bookings/[id]/dispute-status/route')
    const res = await GET(requestWith('tok'), routeParams)
    const body = await res.json()
    expect(body.canOpenDispute).toBe(false)
    expect(body.timeRemainingMs).toBe(0)
    expect(body.status).toBe('CLOSED')
    expect(body.nextSteps).toBe('The dispute is closed.')
  })

  it('exposes dispute status, vendor response, evidence and next steps when open', async () => {
    const dispute = {
      id: 'd-1',
      status: 'OPEN',
      reason: 'POOR_QUALITY',
      description: 'bad',
      vendorResponse: null,
      customerClaim: 'bad',
      adminNotes: null,
      resolution: null,
      resolvedAt: null,
      createdAt: new Date(now.getTime() - 5 * 60 * 60 * 1000),
      updatedAt: new Date(now.getTime() - 5 * 60 * 60 * 1000),
      evidence: [{ id: 'e-1', url: 'https://x.png', fileName: 'x.png', createdAt: new Date() }],
    }
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking({ dispute })))
    const { GET } = await import('@/app/api/bookings/[id]/dispute-status/route')
    const res = await GET(requestWith('tok'), routeParams)
    const body = await res.json()
    expect(body.dispute.status).toBe('OPEN')
    expect(body.dispute.vendorResponded).toBe(false)
    expect(body.dispute.responseWindowRemainingMs).toBeGreaterThan(0)
    expect(body.nextSteps).toContain('waiting for the vendor to respond')
    expect(body.dispute.evidence).toHaveLength(1)
  })

  it('reports RESOLVED_CUSTOMER next step (refund issued)', async () => {
    const dispute = { ...buildBooking().dispute, id: 'd-1', status: 'RESOLVED_CUSTOMER', resolution: 'CUSTOMER' }
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking({ dispute })))
    const { GET } = await import('@/app/api/bookings/[id]/dispute-status/route')
    const res = await GET(requestWith('tok'), routeParams)
    const body = await res.json()
    expect(body.status).toBe('RESOLVED_CUSTOMER')
    expect(body.nextSteps).toContain('refund')
  })

  it('allows admin to view any booking dispute status', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'admin-1', role: 'ADMIN' })
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking()))
    const { GET } = await import('@/app/api/bookings/[id]/dispute-status/route')
    const res = await GET(requestWith('tok'), routeParams)
    expect(res.status).toBe(200)
  })

  it('429 when rate limit exceeded for dispute-status', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
    const { GET } = await import('@/app/api/bookings/[id]/dispute-status/route')
    const res = await GET(requestWith('tok'), routeParams)
    expect(res.status).toBe(429)
  })
})
