import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/performance', () => ({
  PerformanceLogger: class {
    markPrismaStart() { return Date.now() }
    markPrismaEnd() {}
    log() {}
  },
}))

vi.mock('@/lib/booking', () => ({
  getAvailableSlots: vi.fn(),
}))

import { getAvailableSlots } from '@/lib/booking'
import { GET } from '@/app/api/booking-slots/availability/route'

const mockGetAvailableSlots = vi.mocked(getAvailableSlots)

function requestWith(url = 'http://localhost/api/booking-slots/availability?serviceId=service-1') {
  return {
    url,
    method: 'GET',
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetAvailableSlots.mockResolvedValue([{ id: 'slot-1' }])
})

describe('GET /api/booking-slots/availability (public browse)', () => {
  it('200 returns available slots without auth', async () => {
    const res = await GET(requestWith())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.slots).toHaveLength(1)
  })

  it('400 when serviceId missing', async () => {
    const res = await GET(requestWith('http://localhost/api/booking-slots/availability'))
    expect(res.status).toBe(400)
  })
})
