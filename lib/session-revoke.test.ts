import { describe, it, expect, vi, beforeEach } from 'vitest'
import { revokeUserSessions } from '@/lib/session-revoke'

const makeTx = () => ({
  session: {
    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
  },
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('revokeUserSessions', () => {
  it('expires other sessions and keeps the excepted session', async () => {
    const tx = makeTx()

    await revokeUserSessions(tx, 'user_1', { exceptSessionId: 'sess_keep' })

    expect(tx.session.updateMany).toHaveBeenCalledTimes(1)
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: {
        userId: 'user_1',
        isExpired: false,
        sessionId: { not: 'sess_keep' },
      },
      data: {
        isExpired: true,
        expiredAt: expect.any(Date),
      },
    })
  })

  it('revokes all non-expired sessions when no exception is given', async () => {
    const tx = makeTx()

    await revokeUserSessions(tx, 'user_1')

    const [call] = tx.session.updateMany.mock.calls
    expect(call[0].where).toEqual({ userId: 'user_1', isExpired: false })
    expect(call[0].where.sessionId).toBeUndefined()
    expect(call[0].data).toEqual({ isExpired: true, expiredAt: expect.any(Date) })
  })

  it('only targets the given user (ignores other users)', async () => {
    const tx = makeTx()

    await revokeUserSessions(tx, 'user_2')

    const [call] = tx.session.updateMany.mock.calls
    expect(call[0].where.userId).toBe('user_2')
  })

  it('still invokes updateMany when there are no sessions to revoke (count 0)', async () => {
    const tx = makeTx()
    tx.session.updateMany.mockResolvedValue({ count: 0 })

    await revokeUserSessions(tx, 'user_1')

    expect(tx.session.updateMany).toHaveBeenCalledTimes(1)
  })
})
