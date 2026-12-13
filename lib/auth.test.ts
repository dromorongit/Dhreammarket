import { describe, it, expect, vi, beforeEach } from 'vitest'

const randomIntMock = vi.hoisted(() => vi.fn())
const randomBytesMock = vi.hoisted(() => vi.fn(() => Buffer.alloc(0)))

vi.mock('crypto', () => ({
  randomInt: randomIntMock,
  randomBytes: randomBytesMock,
}))

import { generateOTP } from '@/lib/auth'
import { randomInt } from 'crypto'

const mockedRandomInt = vi.mocked(randomInt)

describe('generateOTP', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls crypto.randomInt(100000, 1000000) and returns a six-digit string', () => {
    mockedRandomInt.mockReturnValue(123456)
    const otp = generateOTP()
    expect(mockedRandomInt).toHaveBeenCalledWith(100000, 1000000)
    expect(otp).toBe('123456')
    expect(otp.length).toBe(6)
    expect(/^\d{6}$/.test(otp)).toBe(true)
  })

  it('returns six digits at range boundaries', () => {
    mockedRandomInt.mockReturnValue(100000)
    expect(generateOTP()).toBe('100000')
    mockedRandomInt.mockReturnValue(999999)
    expect(generateOTP()).toBe('999999')
  })
})
