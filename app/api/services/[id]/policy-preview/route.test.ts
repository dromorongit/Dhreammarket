import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/services/[id]/policy-preview/route'

const serviceFindUnique = vi.fn()
const bookingSlotFindUnique = vi.fn()
const calculateBookingDeposit = vi.fn()
const getPolicyFields = vi.fn()
const getMaxReschedules = vi.fn()
const getVendorResponseHours = vi.fn()

vi.mock('@/lib/prisma', () => ({
  getPrisma: () => ({
    service: { findUnique: serviceFindUnique },
    bookingSlot: { findUnique: bookingSlotFindUnique },
  }),
}))

vi.mock('@/lib/booking/deposit', () => ({
  calculateBookingDeposit: vi.fn(),
}))
vi.mock('@/lib/booking/policy', () => ({
  getPolicyFields: vi.fn(),
  getMaxReschedules: vi.fn(),
}))
vi.mock('@/lib/feature-flags', () => ({
  getVendorResponseHours: vi.fn(),
}))

const mockedCalculateBookingDeposit = vi.mocked(calculateBookingDeposit)
const mockedGetPolicyFields = vi.mocked(getPolicyFields)
const mockedGetMaxReschedules = vi.mocked(getMaxReschedules)
const mockedGetVendorResponseHours = vi.mocked(getVendorResponseHours)

beforeEach(() => {
  vi.clearAllMocks()
  mockedGetPolicyFields.mockReturnValue({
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
  mockedGetMaxReschedules.mockReturnValue(2)
  mockedGetVendorResponseHours.mockReturnValue(24)
  mockedCalculateBookingDeposit.mockReturnValue({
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
    serviceFindUnique.mockResolvedValue(null)
    const response = await GET(buildRequest(), { params: { id: 'service_1' } })
    expect(response.status).toBe(404)
  })

  it('returns 404 when slot not found', async () => {
    serviceFindUnique.mockResolvedValue({ id: 'service_1', title: 'Svc', travelFee: { toString: () => '0' }, startingPrice: { toString: () => '5000', mul: () => ({ toString: () => '5000' }) }, category: { policy: {} } })
    bookingSlotFindUnique.mockResolvedValue(null)
    const response = await GET(buildRequest(), { params: { id: 'service_1' } })
    expect(response.status).toBe(404)
  })

  it('returns 400 when slot does not belong to service', async () => {
    serviceFindUnique.mockResolvedValue({ id: 'service_1', title: 'Svc', travelFee: { toString: () => '0' }, startingPrice: { toString: () => '5000', mul: () => ({ toString: () => '5000' }) }, category: { policy: {} } })
    bookingSlotFindUnique.mockResolvedValue({ id: 'slot_1', serviceId: 'other_service', startAt: new Date(), endAt: new Date(), price: { toString: () => '5000' }, currency: 'GHS', status: 'AVAILABLE' })
    const response = await GET(buildRequest(), { params: { id: 'service_1' } })
    expect(response.status).toBe(400)
  })

  it('returns policy preview with cancellation tiers', async () => {
    const startAt = new Date('2026-12-25T10:00:00.000Z')
    serviceFindUnique.mockResolvedValue({
      id: 'service_1',
      title: 'Svc',
      travelFee: { toString: () => '0' },
      startingPrice: { toString: () => '5000', mul: (q: any) => ({ toString: () => String(5000 * q) }) },
      category: { policy: {} },
    })
    bookingSlotFindUnique.mockResolvedValue({
      id: 'slot_1',
      serviceId: 'service_1',
      startAt,
      endAt: new Date(startAt.getTime() + 3600000),
      price: { toString: () => '5000', mul: (q: any) => ({ toString: () => String(5000 * q) }) },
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
