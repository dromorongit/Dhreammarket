import { cookies } from 'next/headers'
import { verifyToken } from '@/lib/auth-middleware'
import { isCrossSiteRequest } from '@/lib/request-origin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  if (isCrossSiteRequest(request)) {
    return new Response(JSON.stringify({ error: 'Forbidden' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  try {
    const cookieStore = cookies()
    const token = cookieStore.get('token')?.value

    if (!token) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const outcome = await verifyToken(token)

    if (!outcome.authenticated) {
      return new Response(JSON.stringify({ error: 'Invalid token' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const { ipAddress, userAgent } = await request.json().catch(() => ({}))

    await updateLastActivity(outcome.sessionId, ipAddress, userAgent)

    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error) {
    console.error('[UPDATE_ACTIVITY] Error:', error)
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

async function updateLastActivity(sessionId: string, ipAddress?: string, userAgent?: string) {
  const { getPrisma } = await import('@/lib/prisma')
  const prisma = getPrisma()
  await prisma.session.updateMany({
    where: { sessionId, isExpired: false },
    data: {
      lastActivity: new Date(),
      ...(ipAddress ? { ipAddress } : {}),
      ...(userAgent ? { userAgent } : {}),
    },
  })
}
