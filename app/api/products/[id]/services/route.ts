import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { PerformanceLogger } from '@/lib/performance'

interface RouteParams {
  params: { id: string }
}

export const dynamic = 'force-dynamic'

// GET /api/products/[id]/services
// Returns the services linked to a product (same store, booking enabled),
// ordered by sortOrder. Public read route.
export async function GET(request: NextRequest, { params }: RouteParams) {
  const perf = new PerformanceLogger(request.method, request.url)
  const prismaPerfStart = perf.markPrismaStart()
  try {
    const { id } = await params

    const product = await getPrisma().product.findUnique({
      where: { id },
      select: {
        id: true,
        storeId: true,
        serviceLinks: {
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            label: true,
            sortOrder: true,
            service: {
              select: {
                id: true,
                slug: true,
                title: true,
                shortDescription: true,
                startingPrice: true,
                depositAmount: true,
                durationMins: true,
                bookingEnabled: true,
                thumbnail: true,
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

    if (!product) {
      return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    }

    const services = product.serviceLinks
      .filter((link) => link.service && link.service.bookingEnabled)
      .map((link) => {
        const service = link.service!
        return {
          linkId: link.id,
          label: link.label,
          sortOrder: link.sortOrder,
          service: {
            id: service.id,
            slug: service.slug,
            title: service.title,
            shortDescription: service.shortDescription,
            startingPrice: Number(service.startingPrice || 0),
            depositAmount: Number(service.depositAmount || 0),
            durationMins: service.durationMins,
            bookingEnabled: service.bookingEnabled,
            thumbnail: service.thumbnail,
            store: service.store,
          },
        }
      })

    perf.log()
    return NextResponse.json({ services })
  } catch (error) {
    perf.markPrismaEnd(prismaPerfStart)
    perf.log()
    console.error('Error fetching product services:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
