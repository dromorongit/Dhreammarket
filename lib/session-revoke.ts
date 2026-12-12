export interface RevokeUserSessionsOptions {
  exceptSessionId?: string
}

type RevokeTx = {
  session: {
    updateMany: (args: any) => Promise<{ count: number }>
  }
}

export async function revokeUserSessions(
  tx: RevokeTx,
  userId: string,
  options: RevokeUserSessionsOptions = {},
): Promise<void> {
  await tx.session.updateMany({
    where: {
      userId,
      isExpired: false,
      ...(options.exceptSessionId ? { sessionId: { not: options.exceptSessionId } } : {}),
    },
    data: {
      isExpired: true,
      expiredAt: new Date(),
    },
  })
}
