import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/services/[id]/policy-preview/route'

const mocks = vi.hoisted(() => ({
  serviceFindUnique: vi.fn(),
  bookingSlotFindUnique: vi.fn(),
  calculateBookingDeposit: vi.fn(),
  getPolicyFields: vi.fn(),
  getMaxReschedules: vi.fn(),
  getVendorResponseHours: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    service: { findUnique: mocks.serviceFindUnique },
    bookingSlot: { findUnique: mocks.bookingSlotFindUnique },
  }),
}))

vi.mock('@/lib/booking/deposit', () => ({
  calculateBookingDeposit: mocks.calculateBookingDeposit,
}))
vi.mock('@/lib/booking/policy', () => ({
  getPolicyFields: mocks.getPolicyFields,
  getMaxReschedules: mocks.getMaxReschedules,
}))
vi.mock('@/lib/feature-flags', () => ({
  getVendorResponseHours: mocks.getVendorResponseHours,
}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getPolicyFields.mockReturnValue({
    cancelWindowHours: 24,
    cancelRefundPct: 100,
    lateCancelWindowHours: 6,
    lateCancelRefundPct: 50,
    noShowRefundPct: 0,
    providerNoShowRefundPct: 100,
    lateArrivalMins: 15,
    rescheduleWindowHours: 2,
    depositPct: 30,
  })
  mocks.getMaxReschedules.mockReturnValue(2)
  mocks.getVendorResponseHours.mockReturnValue(24)
  mocks.calculateBookingDeposit.mockReturnValue({
    depositAmount: { toString: () => '1500', mul: () => ({ toString: () => '1500' }), minus: () => ({ toString: () => '3500' }) },
    depositType: 'percentage',
  })
})

function buildRequest(url = 'http://localhost/api/services/service_1/policy-preview?slotId=slot_1&quantity=1'): NextRequest {
  return new NextRequest(url)
}

describe('Policy preview API', () => {
  it('returns 400 when slotId missing', async () => {
    const response = await GET(buildRequest('http://localhost/api/services/service_1/policy-preview'), { params: { id: 'service_1' } })
    expect(response.status).toBe(400)
  })

  it('returns 404 when service not found', async () => {
    mocks.serviceFindUnique.mockResolvedValue(null)
    const response = await GET(buildRequest(), { params: { id: 'service_1' } })
    expect(response.status).toBe(404)
  })

  it('returns 404 when slot not found', async () => {
    mocks.serviceFindUnique.mockResolvedValue({ id: 'service_1', title: 'Svc', travelFee: { toString: () => '0' }, startingPrice: { toString: () => '5000', mul: () => ({ toString: () => '5000' }) }, category: { policy: {} } })
    mocks.bookingSlotFindUnique.mockResolvedValue(null)
    const response = await GET(buildRequest(), { params: { id: 'service_1' } })
    expect(response.status).toBe(404)
  })

  it('returns 400 when slot does not belong to service', async () => {
    mocks.serviceFindUnique.mockResolvedValue({ id: 'service_1', title: 'Svc', travelFee: { toString: () => '0' }, startingPrice: { toString: () => '5000', mul: () => ({ toString: () => '5000' }) }, category: { policy: {} } })
    mocks.bookingSlotFindUnique.mockResolvedValue({ id: 'slot_1', serviceId: 'other_service', startAt: new Date(), endAt: new Date(), price: { toString: () => '5000' }, currency: 'GHS', status: 'AVAILABLE' })
    const response = await GET(buildRequest(), { params: { id: 'service_1' } })
    expect(response.status).toBe(400)
  })

  it('returns policy preview with cancellation tiers', async () => {
    const startAt = new Date('2026-12-25T10:00:00.000Z')
    mocks.serviceFindUnique.mockResolvedValue({
      id: 'service_1',
      title: 'Svc',
      travelFee: { toString: () => '0' },
      startingPrice: {
        toString: () => '5000',
        mul: (q: any) => ({ toString: () => String(5000 * q), minus: () => ({ toString: () => '3500' }) }),
      },
      category: { policy: {} },
    })
    mocks.bookingSlotFindUnique.mockResolvedValue({
      id: 'slot_1',
      serviceId: 'service_1',
      startAt,
      endAt: new Date(startAt.getTime() + 3600000),
      price: {
        toString: () => '5000',
        mul: (q: any) => ({ toString: () => String(5000 * q), minus: () => ({ toString: () => '3500' }) }),
      },
      currency: 'GHS',
      status: 'AVAILABLE',
    })

    const response = await GET(buildRequest(), { params: { id: 'service_1' } })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.serviceId).toBe('service_1')
    expect(body.slotId).toBe('slot_1')
    expect(Array.isArray(body.cancellationTiers)).toBe(true)
    expect(body.cancellationTiers.length).toBeGreaterThan(0)
    expect(body.policy.cancelWindowHours).toBe(24)
    expect(body.text).toContain('Cancellation tiers:')
  })
})
