import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { revokeUserSessions } from '@/lib/session-revoke'
import { verifyResetToken, hashPassword } from '@/lib/auth'
import { rateLimit } from '@/lib/rate-limit'
import { validatePassword } from '@/lib/password-validation'
import { isCrossSiteRequest } from '@/lib/request-origin'

export async function POST(request: NextRequest) {
  if (isCrossSiteRequest(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const rateLimitCheck = rateLimit('reset-password')(request)
  if (rateLimitCheck.success !== true) {
    return rateLimitCheck.response
  }

  try {
    const { selector, token, password } = await request.json()

    if (!selector || !token || !password) {
      return NextResponse.json({ error: 'Selector, token, and password are required' }, { status: 400 })
    }

    const passwordValidationError = validatePassword(password)
    if (passwordValidationError) {
      return NextResponse.json({ error: passwordValidationError }, { status: 400 })
    }

    // O(1) indexed lookup using selector
    let authTokenRecord = await getPrisma().authToken.findUnique({
      where: { selector },
      include: { user: true },
    })

    if (!authTokenRecord || !authTokenRecord.user) {
      return NextResponse.json({ error: 'Invalid or expired reset token' }, { status: 400 })
    }

    // Verify token hasn't been used
    if (authTokenRecord.usedAt !== null) {
      return NextResponse.json({ error: 'Reset token has already been used' }, { status: 400 })
    }

    // Verify token hasn't expired
    if (authTokenRecord.expiresAt < new Date()) {
      return NextResponse.json({ error: 'Reset token has expired' }, { status: 400 })
    }

    // Verify token type is PASSWORD_RESET
    if (authTokenRecord.tokenType !== 'PASSWORD_RESET') {
      return NextResponse.json({ error: 'Invalid token type' }, { status: 400 })
    }

    // Verify the secret token against stored hash
    if (!verifyResetToken(token, authTokenRecord.tokenHash)) {
      return NextResponse.json({ error: 'Invalid reset token' }, { status: 400 })
    }

    // Hash the new password
    const hashedPassword = await hashPassword(password)

    // Update password, mark token as used, and revoke all sessions in one transaction
    await getPrisma().$transaction(async (tx) => {
      await tx.user.update({
        where: { id: authTokenRecord.userId },
        data: {
          password: hashedPassword,
        },
      })

      // Mark token as used
      await tx.authToken.update({
        where: { id: authTokenRecord.id },
        data: { usedAt: new Date() },
      })

      await revokeUserSessions(tx, authTokenRecord.userId)
    })

    // Non-blocking audit log
    try {
      const ipAddress = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 
                        request.headers.get('x-real-ip') || 'unknown'
      const userAgent = request.headers.get('user-agent') || undefined
      
      await getPrisma().auditLog.create({
        data: {
          userId: authTokenRecord.userId,
          userRole: authTokenRecord.user.role,
          action: 'PASSWORD_RESET_COMPLETED',
          entityType: 'User',
          entityId: authTokenRecord.userId,
          ipAddress,
          userAgent,
        },
      })
    } catch (auditError) {
      console.error('Failed to create audit log:', auditError)
    }

    return NextResponse.json({ message: 'Password reset successfully' }, { status: 200 })
  } catch (error) {
    console.error('Reset password error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
