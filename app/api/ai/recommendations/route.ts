import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth-middleware'
import { getAIEngine } from '@/lib/ai/rule-based-engine'
import type { RecommendationReason } from '@/lib/ai/types'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    const outcome = token ? await verifyToken(token) : null
    let payload: any = null
    if (outcome?.authenticated) {
      payload = outcome
    }

    const type = request.nextUrl.searchParams.get('type') || 'RECOMMENDED_FOR_YOU'
    const entityId = request.nextUrl.searchParams.get('entityId')
    const entityType = request.nextUrl.searchParams.get('entityType') as any
    const limit = parseInt(request.nextUrl.searchParams.get('limit') || '10')
    const userId = payload?.userId

    // For RECOMMENDED_FOR_YOU, if user is not logged in, fall back to trending
    const effectiveType = type === 'RECOMMENDED_FOR_YOU' && !userId ? 'TRENDING' : type

    const engine = getAIEngine()

    const reasonsMap: Record<string, string[]> = {
      RECOMMENDED_FOR_YOU: ['RECOMMENDED_FOR_YOU'],
      SIMILAR_ITEMS: ['SIMILAR_ITEMS'],
      FREQUENTLY_BOUGHT: ['FREQUENTLY_BOUGHT'],
      PERSONALIZED: ['VIEWED', 'PURCHASED', 'BOOKED', 'WISHLIST', 'VENDOR_FOLLOWING'],
      TRENDING: ['TRENDING'],
    }

    const reasons = (reasonsMap[effectiveType] ?? ['RECOMMENDED_FOR_YOU']) as RecommendationReason[]

    const input = {
      userId: effectiveType === 'RECOMMENDED_FOR_YOU' || effectiveType === 'PERSONALIZED' || effectiveType === 'TRENDING' ? userId : undefined,
      entityType: entityType || undefined,
      entityId: entityId || undefined,
      limit,
      reasons,
      excludeIds: [],
    }

    const recommendations = await engine.getRecommendations(input)

    return NextResponse.json({ recommendations })
  } catch (error) {
    console.error('Error fetching AI recommendations:', error)
    // Log stack trace for debugging
    if (error instanceof Error) {
      console.error('Stack trace:', error.stack)
    }
    return NextResponse.json({ error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 })
  }
}