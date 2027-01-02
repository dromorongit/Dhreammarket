import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { PerformanceLogger } from '@/lib/performance'

interface RouteParams {
  params: { id: string }
}

export const dynamic = 'force-dynamic'

// GET /api/services/[id]/products
// Returns the products linked to a service (same store), ordered by sortOrder.
// Public read route.
export async function GET(request: NextRequest, { params }: RouteParams) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()
  try {
    const { id } = await params

    const service = await getPrisma().service.findUnique({
      where: { id },
      select: {
        id: true,
        vendorId: true,
        productLinks: {
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            label: true,
            sortOrder: true,
            product: {
              select: {
                id: true,
                slug: true,
                name: true,
                price: true,
                salesPrice: true,
                dealsPrice: true,
                stock: true,
                availabilityType: true,
                images: {
                  take: 1,
                  select: { id: true, url: true, alt: true },
                },
                store: {
                  select: {
                    id: true,
                    name: true,
                    slug: true,
                    isVerified: true,
                  },
                },
              },
            },
          },
        },
      },
    })

    perf.markPrismaEnd(prismaPerfStart)

    if (!service) {
      return NextResponse.json({ error: 'Service not found' }, { status: 404 })
    }

    const products = service.productLinks.map((link) => ({
      linkId: link.id,
      label: link.label,
      sortOrder: link.sortOrder,
      product: {
        id: link.product.id,
        slug: link.product.slug,
        name: link.product.name,
        price: link.product.price,
        salesPrice: link.product.salesPrice,
        dealsPrice: link.product.dealsPrice,
        stock: link.product.stock,
        availabilityType: link.product.availabilityType,
        images: link.product.images,
        store: link.product.store,
      },
    }))

    perf.log()
    return NextResponse.json({ products })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching service products:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
