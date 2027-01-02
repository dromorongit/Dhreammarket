import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { z } from 'zod'

const createPortfolioItemSchema = z.object({
  storeId: z.string().cuid('Invalid store ID'),
  serviceId: z.string().cuid('Invalid service ID').optional().nullable(),
  imageUrl: z.string().url('Invalid image URL'),
  caption: z.string().max(200, 'Caption must be 200 characters or less').optional().nullable(),
  sortOrder: z.number().int().nonnegative().optional().default(0),
})

const reorderSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().cuid('Invalid portfolio item ID'),
      sortOrder: z.number().int().nonnegative(),
    })
  ),
})

export const dynamic = 'force-dynamic'

async function getVendorStoreId(userId: string): Promise<string | null> {
  const store = await getPrisma().store.findUnique({
    where: { userId },
    select: { id: true },
  })
  return store?.id ?? null
}

export async function GET(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const url = new URL(request.url)
    const storeId = url.searchParams.get('storeId')
    const serviceId = url.searchParams.get('serviceId')

    if (!storeId) {
      return NextResponse.json({ error: 'storeId is required' }, { status: 400 })
    }

    const items = await getPrisma().providerPortfolioItem.findMany({
      where: {
        storeId,
        ...(serviceId ? { serviceId } : {}),
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        storeId: true,
        serviceId: true,
        imageUrl: true,
        caption: true,
        sortOrder: true,
        createdAt: true,
      },
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ items })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching portfolio items:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    if (payload.role !== 'VENDOR' && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
      return NextResponse.json({ error: 'Forbidden: Only vendors can manage portfolio items' }, { status: 403 })
    }

    const body = await request.json()
    const parseResult = createPortfolioItemSchema.safeParse(body)
    if (!parseResult.success) {
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const { storeId, serviceId, imageUrl, caption, sortOrder } = parseResult.data

    const vendorStoreId = await getVendorStoreId(payload.userId)
    if (!vendorStoreId) {
      return NextResponse.json({ error: 'Store not found' }, { status: 404 })
    }

    if (storeId !== vendorStoreId && payload.role !== 'ADMIN' && payload.role !== 'SUPER_ADMIN') {
      return NextResponse.json({ error: 'Forbidden: Not your store' }, { status: 403 })
    }

    const item = await getPrisma().providerPortfolioItem.create({
      data: {
        storeId,
        serviceId: serviceId || null,
        imageUrl,
        caption: caption || null,
        sortOrder,
      },
      select: {
        id: true,
        storeId: true,
        serviceId: true,
        imageUrl: true,
        caption: true,
        sortOrder: true,
        createdAt: true,
      },
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ item }, { status: 201 })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error creating portfolio item:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
