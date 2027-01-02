import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  getPrisma: vi.fn(),
}))

vi.mock('@/lib/auth-middleware', () => ({
  verifyToken: vi.fn(),
}))

vi.mock('@/lib/booking', () => ({
  getBookingSlotById: vi.fn(),
  updateBookingSlot: vi.fn(),
  cancelBookingSlot: vi.fn(),
}))

vi.mock('@/lib/booking/validation', () => ({
  updateSlotSchema: { safeParse: vi.fn(() => ({ success: true, data: { status: 'AVAILABLE' } })) },
}))

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

import { verifyToken } from '@/lib/auth-middleware'
import { getBookingSlotById, updateBookingSlot, cancelBookingSlot } from '@/lib/booking'
import { GET, PATCH, DELETE } from '@/app/api/booking-slots/[id]/route'

const mockVerifyToken = vi.mocked(verifyToken)
const mockGetBookingSlotById = vi.mocked(getBookingSlotById)
const mockUpdateBookingSlot = vi.mocked(updateBookingSlot)
const mockCancelBookingSlot = vi.mocked(cancelBookingSlot)

const slot = { id: 'slot-1', vendorId: 'vendor-1', storeId: 'store-1', status: 'AVAILABLE' }

function requestWith(body: unknown, token = 'tok', url = 'http://localhost/api/booking-slots/slot-1') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url,
    json: async () => body,
    method: 'PATCH',
  } as any
}

function getRequestWith(token = 'tok') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url: 'http://localhost/api/booking-slots/slot-1',
    method: 'GET',
  } as any
}

function deleteRequestWith(token = 'tok') {
  return {
    cookies: { get: vi.fn(() => ({ value: token })) },
    url: 'http://localhost/api/booking-slots/slot-1',
    method: 'DELETE',
  } as any
}

// This route types params as { id: string } (not a Promise)
const routeParams = { params: { id: 'slot-1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'vendor-1', role: 'VENDOR' })
  mockGetBookingSlotById.mockResolvedValue(slot)
  mockUpdateBookingSlot.mockResolvedValue({ slot, error: null })
  mockCancelBookingSlot.mockResolvedValue({ success: true, error: null })
})

describe('GET /api/booking-slots/[id] (public)', () => {
  it('200 returns slot without auth', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await GET(getRequestWith(null), routeParams)
    expect(res.status).toBe(200)
  })
})

describe('PATCH /api/booking-slots/[id]', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await PATCH(requestWith({ status: 'AVAILABLE' }, null), routeParams)
    expect(res.status).toBe(401)
  })

  it('400 when wrong caller is rejected by slot ownership (no write completes)', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
    mockUpdateBookingSlot.mockResolvedValue({ slot: null, error: 'Forbidden: Not the slot vendor' })
    const res = await PATCH(requestWith({ status: 'AVAILABLE' }), routeParams)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Forbidden: Not the slot vendor')
    expect(mockUpdateBookingSlot).toHaveBeenCalledWith('slot-1', 'customer-1', expect.any(Object), expect.anything())
  })
})

describe('DELETE /api/booking-slots/[id]', () => {
  it('401 when no token', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: false })
    const res = await DELETE(deleteRequestWith(null), routeParams)
    expect(res.status).toBe(401)
  })

  it('400 when wrong caller is rejected by slot ownership (no cancellation completes)', async () => {
    mockVerifyToken.mockResolvedValue({ authenticated: true, userId: 'customer-1', role: 'CUSTOMER' })
    mockCancelBookingSlot.mockResolvedValue({ success: false, error: 'Forbidden: Not the slot vendor' })
    const res = await DELETE(deleteRequestWith(), routeParams)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('Forbidden: Not the slot vendor')
    expect(mockCancelBookingSlot).toHaveBeenCalledWith('slot-1', 'customer-1', expect.anything())
  })
})
