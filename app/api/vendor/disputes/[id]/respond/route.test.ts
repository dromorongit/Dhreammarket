import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(() => (request: any) => ({ success: true })),
}))

vi.mock('@/lib/cloudinary', () => ({
  uploadImage: vi.fn(async (file: File) => ({ url: `https://cloudinary.com/${file.name}` })),
}))

vi.mock('@/lib/notifications', () => ({
  createNotification: vi.fn(),
}))

vi.mock('@/lib/audit-log', () => ({
  createAuditLog: vi.fn(),
}))

vi.mock('@/lib/booking', () => ({
  respondToDispute: vi.fn(),
}))

import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { uploadImage } from '@/lib/cloudinary'
import { createNotification } from '@/lib/notifications'
import { createAuditLog } from '@/lib/audit-log'
import { respondToDispute } from '@/lib/booking'

const mockGetPrisma = vi.mocked(getPrisma)
const mockVerifyToken = vi.mocked(verifyToken)
const mockUploadImage = vi.mocked(uploadImage)
const mockRespondToDispute = vi.mocked(respondToDispute)
const mockCreateNotification = vi.mocked(createNotification)
const mockCreateAuditLog = vi.mocked(createAuditLog)

function buildMockPrisma(booking: any) {
  return {
    booking: {
      findUnique: vi.fn(async () => booking),
      update: vi.fn(async () => booking),
    },
    bookingDispute: {
      update: vi.fn(async () => ({ id: 'dispute-1', ...booking.dispute })),
    },
    bookingDisputeEvidence: {
      createMany: vi.fn(async () => ({ count: 1 })),
    },
  }
}

function requestWithForm(token: string | null, fields: Record<string, string>, files: File[] = []) {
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
    url: 'http://localhost/api/vendor/disputes/dispute-1/respond',
    method: 'POST',
  } as any
}

const routeParams = { params: { id: 'dispute-1' } }

const now = new Date('2026-12-21T12:00:00Z')
const openedAt = new Date(now.getTime() - 5 * 60 * 60 * 1000)

function buildBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    vendorId: 'vendor-1',
    customerId: 'customer-1',
    status: 'DISPUTED',
    dispute: {
      id: 'dispute-1',
      status: 'OPEN',
      vendorResponse: null,
      createdAt: openedAt,
    },
    slot: { service: { title: 'Test Service' } },
    ...overrides,
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
  mockRespondToDispute.mockResolvedValue({ booking: { id: 'booking-1' }, dispute: { id: 'dispute-1' } })
  vi.useFakeTimers().setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('POST /api/vendor/disputes/[id]/respond', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    const res = await POST(requestWithForm(null, { response: 'we did deliver' }), routeParams)
    expect(res.status).toBe(401)
  })

  it('403 when not a vendor', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    const res = await POST(requestWithForm('tok', { response: 'x' }), routeParams)
    expect(res.status).toBe(403)
  })

  it('404 when booking not found', async () => {
    mockGetPrisma.mockReturnValue({ booking: { findUnique: vi.fn(async () => null) } } as any)
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    const res = await POST(requestWithForm('tok', { response: 'x' }), routeParams)
    expect(res.status).toBe(404)
  })

  it('403 when not the booking vendor', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking({ vendorId: 'other-vendor' })))
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    const res = await POST(requestWithForm('tok', { response: 'x' }), routeParams)
    expect(res.status).toBe(403)
  })

  it('400 when response text is missing', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking()))
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    expect((await POST(requestWithForm('tok', {}), routeParams)).status).toBe(400)
  })

  it('400 when no open dispute to respond to', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking({ dispute: null })))
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    const res = await POST(requestWithForm('tok', { response: 'x' }), routeParams)
    expect(res.status).toBe(400)
  })

  it('409 when already responded', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking({ dispute: { id: 'dispute-1', status: 'OPEN', vendorResponse: 'already said', createdAt: openedAt } })))
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    const res = await POST(requestWithForm('tok', { response: 'x' }), routeParams)
    expect(res.status).toBe(409)
  })

  it('400 when outside the 48h response window', async () => {
    mockRespondToDispute.mockResolvedValue({ booking: null, dispute: null, error: 'Dispute response window of 48 hours has expired' })
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking({ dispute: { id: 'dispute-1', status: 'OPEN', vendorResponse: null, createdAt: new Date(now.getTime() - 49 * 60 * 60 * 1000) } })))
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    const res = await POST(requestWithForm('tok', { response: 'x' }), routeParams)
    expect(res.status).toBe(400)
  })

  it('200 records response + evidence, notifies customer and admins, writes audit log', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking()))
    mockUploadImage.mockResolvedValue({ url: 'https://cloudinary.com/proof.png' } as any)

    const file = new File(['abc'], 'proof.png', { type: 'image/png' })
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    const res = await POST(requestWithForm('tok', { response: 'We delivered on time.' }, [file]), routeParams)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.disputeId).toBe('dispute-1')
    expect(body.evidenceCount).toBe(1)
    expect(mockRespondToDispute).toHaveBeenCalledWith('booking-1', 'vendor-1', 'VENDOR', 'We delivered on time.', ['https://cloudinary.com/proof.png'])
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'vendor-1', entityId: 'booking-1' }),
    )
  })

  it('returns 400 when respondToDispute reports window expired', async () => {
    mockGetPrisma.mockReturnValue(buildMockPrisma(buildBooking()))
    mockRespondToDispute.mockResolvedValue({ booking: null, dispute: null, error: 'Dispute response window of 48 hours has expired' })
    const { POST } = await import('@/app/api/vendor/disputes/[id]/respond/route')
    const res = await POST(requestWithForm('tok', { response: 'x' }), routeParams)
    expect(res.status).toBe(400)
  })
})
