import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { PerformanceLogger } from '@/lib/performance'
import { z } from 'zod'

const reorderSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().cuid('Invalid portfolio item ID'),
      sortOrder: z.number().int().nonnegative(),
    })
  ),
})

const updateSchema = z.object({
  imageUrl: z.string().url('Invalid image URL').optional(),
  caption: z.string().max(200, 'Caption must be 200 characters or less').optional().nullable(),
  sortOrder: z.number().int().nonnegative().optional(),
  serviceId: z.string().cuid('Invalid service ID').optional().nullable(),
})

export const dynamic = 'force-dynamic'

async function getVendorStoreId(userId: string): Promise<string | null> {
  const store = await getPrisma().store.findUnique({
    where: { userId },
    select: { id: true },
  })
  return store?.id ?? null
}

async function canManageItem(item: { storeId: string }, payload: { role: string; userId: string }): Promise<boolean> {
  if (payload.role === 'ADMIN' || payload.role === 'SUPER_ADMIN') return true
  const vendorStoreId = await getVendorStoreId(payload.userId)
  return vendorStoreId === item.storeId
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params
    const item = await getPrisma().providerPortfolioItem.findUnique({
      where: { id },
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

    if (!item) {
      return NextResponse.json({ error: 'Portfolio item not found' }, { status: 404 })
    }

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ item })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching portfolio item:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params

    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    const existing = await getPrisma().providerPortfolioItem.findUnique({
      where: { id },
      select: { id: true, storeId: true },
    })

    if (!existing) {
      return NextResponse.json({ error: 'Portfolio item not found' }, { status: 404 })
    }

    if (!(await canManageItem(existing, payload))) {
      return NextResponse.json({ error: 'Forbidden: Not your portfolio item' }, { status: 403 })
    }

    const body = await request.json()
    const parseResult = updateSchema.safeParse(body)
    if (!parseResult.success) {
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.flatten() }, { status: 400 })
    }

    const item = await getPrisma().providerPortfolioItem.update({
      where: { id },
      data: {
        ...(parseResult.data.imageUrl !== undefined && { imageUrl: parseResult.data.imageUrl }),
        ...(parseResult.data.caption !== undefined && { caption: parseResult.data.caption }),
        ...(parseResult.data.sortOrder !== undefined && { sortOrder: parseResult.data.sortOrder }),
        ...(parseResult.data.serviceId !== undefined && { serviceId: parseResult.data.serviceId }),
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
    return NextResponse.json({ item })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error updating portfolio item:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()

  try {
    const { id } = await params

    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const payload = outcome

    const existing = await getPrisma().providerPortfolioItem.findUnique({
      where: { id },
      select: { id: true, storeId: true },
    })

    if (!existing) {
      return NextResponse.json({ error: 'Portfolio item not found' }, { status: 404 })
    }

    if (!(await canManageItem(existing, payload))) {
      return NextResponse.json({ error: 'Forbidden: Not your portfolio item' }, { status: 403 })
    }

    await getPrisma().providerPortfolioItem.delete({
      where: { id },
    })

    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    return NextResponse.json({ success: true })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error deleting portfolio item:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
