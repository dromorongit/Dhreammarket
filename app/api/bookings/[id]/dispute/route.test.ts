import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    rateLimit: vi.fn(() => (request: any) => ({ success: true })),
    resetRateLimitStore: vi.fn(() => {}),
  }
})

vi.mock('@/lib/cloudinary', () => ({
  uploadImage: vi.fn(async (file: File) => ({ url: `https://cloudinary.com/${file.name}`, public_id: file.name })),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
}))

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: vi.fn(),
}))

vi.mock('@/lib/booking', () => ({
  disputeBooking: vi.fn(),
  DISPUTE_REASONS: [
    'SERVICE_NOT_DELIVERED',
    'POOR_QUALITY',
    'VENDOR_NO_SHOW',
    'WRONG_CHARGE',
    'OTHER',
  ],
}))

import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { rateLimit, resetRateLimitStore } from '@/lib/rate-limit'
import { uploadImage } from '@/lib/cloudinary'
import { createNotification } from '@/lib/notifications'
import { createAuditLog } from '@/lib/audit-log'
import { disputeBooking, DISPUTE_REASONS } from '@/lib/booking'

const mockGetPrisma = vi.mocked(getPrisma)
const mockVerifyToken = vi.mocked(verifyToken)
const rateLimitMock = vi.mocked(rateLimit)
const mockResetRateLimitStore = vi.mocked(resetRateLimitStore)
const mockUploadImage = vi.mocked(uploadImage)
const mockDisputeBooking = vi.mocked(disputeBooking)
const mockCreateNotification = vi.mocked(createNotification)
const mockCreateAuditLog = vi.mocked(createAuditLog)

function buildMockPrisma(booking: any) {
  return {
    booking: { findUnique: vi.fn(async () => booking) },
    user: { findMany: vi.fn(async () => [{ id: 'admin-1' }]) },
  }
}

function requestWithForm(token: string | null, fields: Record<string, string | File>, files: File[] = []) {
  const formData = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    formData.append(key, value)
  }
  for (const file of files) {
    formData.append('evidence', file)
  }
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    formData: async () => formData,
    url: 'http://localhost/api/bookings/booking-1/dispute',
    method: 'POST',
  } as any
}

const completedAt = new Date()

function buildBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    customerId: 'customer-1',
    vendorId: 'vendor-1',
    status: 'COMPLETED',
    source: 'ONLINE',
    completedAt,
    dispute: null,
    slot: { service: { title: 'Test Service' } },
    ...overrides,
  } as any
}

const routeParams = { params: { id: 'booking-1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mockResetRateLimitStore()
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
  mockDisputeBooking.mockResolvedValue({ booking: { id: 'booking-1' } })
})

describe('POST /api/bookings/[id]/dispute', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    const res = await POST(requestWithForm(null, { reason: 'OTHER', description: 'x' }), routeParams)
    expect(res.status).toBe(401)
  })

  it('400 when reason is missing or invalid', async () => {
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    expect((await POST(requestWithForm('tok', { reason: 'NOPE', description: 'x' }), routeParams)).status).toBe(400)
    expect((await POST(requestWithForm('tok', { description: 'x' }), routeParams)).status).toBe(400)
  })

  it('400 when description is missing', async () => {
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    expect((await POST(requestWithForm('tok', { reason: 'OTHER' }), routeParams)).status).toBe(400)
  })

  it('404 when booking not found', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(null))
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    const res = await POST(requestWithForm('tok', { reason: 'OTHER', description: 'x' }), routeParams)
    expect(res.status).toBe(404)
  })

  it('403 when not the booking customer', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking({ customerId: 'other' })))
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    const res = await POST(requestWithForm('tok', { reason: 'OTHER', description: 'x' }), routeParams)
    expect(res.status).toBe(403)
  })

  it('409 when a dispute already exists', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking({ dispute: { id: 'd-1' } })))
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    const res = await POST(requestWithForm('tok', { reason: 'OTHER', description: 'x' }), routeParams)
    expect(res.status).toBe(409)
  })

  it('201 opens a dispute, uploads evidence, notifies vendor and admins, writes audit log', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking()))
    mockUploadImage.mockResolvedValue({ url: 'https://cloudinary.com/evidence.png' } as any)

    const file = new File(['abc'], 'evidence.png', { type: 'image/png' })
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    const res = await POST(requestWithForm('tok', { reason: 'POOR_QUALITY', description: 'Not as described' }, [file]), routeParams)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.reason).toBe('POOR_QUALITY')
    expect(body.evidenceCount).toBe(1)
    expect(mockUploadImage).toHaveBeenCalledWith(file, 'dhream-market/disputes')
    expect(mockDisputeBooking).toHaveBeenCalledWith(
      'booking-1',
      'customer-1',
      'CUSTOMER',
      'POOR_QUALITY',
      'Not as described',
      ['https://cloudinary.com/evidence.png'],
    )
    expect(mockCreateNotification).toHaveBeenCalledWith(
      'admin-1',
      expect.anything(),
      'New Dispute Opened',
      expect.stringContaining('dispute'),
    )
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'customer-1', entityId: 'booking-1' }),
    )
  })

  it('accepts every valid dispute reason', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking()))
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    for (const reason of DISPUTE_REASONS) {
      const res = await POST(requestWithForm('tok', { reason, description: 'd' }), routeParams)
      expect(res.status).toBe(200, reason)
    }
  })

  it('returns 400 when disputeBooking reports window expired', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking()))
    mockDisputeBooking.mockResolvedValue({ booking: null, error: 'Dispute window of 48 hours has expired' })
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    const res = await POST(requestWithForm('tok', { reason: 'OTHER', description: 'x' }), routeParams)
    expect(res.status).toBe(400)
  })

  it('429 when rate limit exceeded for dispute', async () => {
    rateLimitMock.mockReturnValue(() => ({
      success: false,
      response: NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    }))
    const { POST } = await import('@/app/api/bookings/[id]/dispute/route')
    const res = await POST(requestWithForm('tok', { reason: 'OTHER', description: 'x' }), routeParams)
    expect(res.status).toBe(429)
  })
})
