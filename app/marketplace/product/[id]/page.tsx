import type { Metadata, Viewport } from 'next'
import { getPrisma } from '@/lib/prisma'
import { redirect } from 'next/navigation'
import { SITE_URL } from '@/lib/site-config'
import ProductClient from './product-client'
import { ProductJsonLd } from '@/components/seo/ProductJsonLd'
import { BreadcrumbJsonLd } from '@/components/seo/BreadcrumbJsonLd'
import { getOptimizedCloudinaryUrl } from '@/lib/cloudinary-image'
import { isTrustProfileEnabled } from '@/lib/feature-flags'
import { getCachedSellerTrustProfile } from '@/lib/trust/cached-profile'
import { composeProfile } from '@/lib/trust/metrics'
import { rehydrateProfileInput } from '@/lib/trust/rehydrate'

const DEFAULT_OG_IMAGE = '/assets/images/dhreammarket.png'

interface RelatedProduct {
  id: string
  slug: string | null
  name: string
  price: number
  salesPrice: number | null
  dealsPrice: number | null
  stock: number
  availabilityType: string | null
  images: Array<{ id: string; url: string; alt: string | null }>
  store: { id: string; name: string; slug: string | null; isVerified: boolean; badgeTier: string | null }
  category: { id: string; name: string; slug: string | null } | null
  isReturnable: boolean
}

interface ProductForMetadata {
  id: string
  slug: string | null
  name: string | null
  description: string | null
  price: number
  stock: number
  availabilityType: string | null
  images: Array<{ url: string; alt: string | null }> | null
  store: { id: string; name: string; slug: string | null; logo: string | null } | null
  brandRelation: { name: string } | null
  averageRating: number
  reviewCount: number
  vendorProducts: RelatedProduct[]
  relatedProducts: RelatedProduct[]
  linkedServices: Array<{
    label: string
    sortOrder: number
    service: {
      id: string
      slug: string
      title: string
      startingPrice: number
      depositAmount: number
      thumbnail: string | null
      bookingEnabled: boolean
    }
  }>
}

async function getProductInfo(idOrSlug: string): Promise<ProductForMetadata | null> {
  try {
    const product = await getPrisma().product.findUnique({
      where: { slug: idOrSlug },
      select: {
        id: true,
        slug: true,
        name: true,
        description: true,
        price: true,
        stock: true,
        availabilityType: true,
        averageRating: true,
        reviewCount: true,
        images: { select: { url: true, alt: true } },
        store: { select: { id: true, name: true, slug: true, logo: true } },
        brandRelation: { select: { name: true } },
        category: { select: { id: true, name: true, slug: true } },
      },
    })

    let vendorProducts: RelatedProduct[] = []
    let relatedProducts: RelatedProduct[] = []

    if (product) {
      if (product.store?.id) {
        vendorProducts = await getPrisma().product.findMany({
          where: {
            storeId: product.store.id,
            id: { not: product.id },
          },
          take: 8,
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            slug: true,
            name: true,
            price: true,
            salesPrice: true,
            dealsPrice: true,
            stock: true,
            availabilityType: true,
            isReturnable: true,
            images: { take: 1, select: { id: true, url: true, alt: true } },
            store: { select: { id: true, name: true, slug: true, isVerified: true, badgeTier: true } },
            category: { select: { id: true, name: true, slug: true } },
          },
        })
      }

      if (product.category?.id) {
        const categoryProducts = await getPrisma().product.findMany({
          where: {
            categoryId: product.category.id,
            id: { not: product.id },
          },
          take: 8,
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            slug: true,
            name: true,
            price: true,
            salesPrice: true,
            dealsPrice: true,
            stock: true,
            availabilityType: true,
            isReturnable: true,
            images: { take: 1, select: { id: true, url: true, alt: true } },
            store: { select: { id: true, name: true, slug: true, isVerified: true, badgeTier: true } },
            category: { select: { id: true, name: true, slug: true } },
          },
        })
        const vendorProductIds = new Set(vendorProducts.map((p) => p.id))
        relatedProducts = categoryProducts.filter((p) => !vendorProductIds.has(p.id))
      }

      const links = await getPrisma().productServiceLink.findMany({
        where: { productId: product.id },
        orderBy: { sortOrder: 'asc' },
        select: {
          label: true,
          sortOrder: true,
          service: {
            select: {
              id: true,
              slug: true,
              title: true,
              startingPrice: true,
              depositAmount: true,
              thumbnail: true,
              bookingEnabled: true,
            },
          },
        },
      })
      const linkedServices = links.map((l) => ({
        label: l.label,
        sortOrder: l.sortOrder,
        service: {
          id: l.service.id,
          slug: l.service.slug,
          title: l.service.title,
          startingPrice: Number(l.service.startingPrice || 0),
          depositAmount: Number(l.service.depositAmount || 0),
          thumbnail: l.service.thumbnail,
          bookingEnabled: l.service.bookingEnabled,
        },
      }))

      return {
        id: product.id,
        slug: product.slug,
        name: product.name,
        description: product.description,
        price: product.price,
        stock: product.stock,
        availabilityType: product.availabilityType,
        images: product.images,
        store: product.store,
        brandRelation: product.brandRelation,
        averageRating: product.averageRating ?? 0,
        reviewCount: product.reviewCount ?? 0,
        vendorProducts,
        relatedProducts,
        linkedServices,
      }
    }

    const productById = await getPrisma().product.findUnique({
      where: { id: idOrSlug },
      select: {
        id: true,
        slug: true,
        name: true,
        description: true,
        price: true,
        stock: true,
        availabilityType: true,
        averageRating: true,
        reviewCount: true,
        images: { select: { url: true, alt: true } },
        store: { select: { id: true, name: true, slug: true, logo: true } },
        brandRelation: { select: { name: true } },
        category: { select: { id: true, name: true, slug: true } },
      },
    })

    if (productById) {
      redirect(`/marketplace/product/${productById.slug}`)
    }

    return null
  } catch {
    return null
  }
}

function truncateDescription(description: string | null, maxChars: number = 160): string {
  if (!description) return 'Discover quality products from verified Ghanaian vendors on Dhream Market.'
  return description.length > maxChars ? description.substring(0, maxChars).trim() + '...' : description
}

export async function generateMetadata({ params }: { params: { id: string } }): Promise<Metadata> {
  const product = await getProductInfo(params.id)

  const title = product?.name ?? 'Product - Dhream Market'
  let description = truncateDescription(product?.description ?? null)

  if (isTrustProfileEnabled() && product?.store?.id) {
    try {
      const cached = await getCachedSellerTrustProfile(product.store.id)
      if (cached.found) {
        const profile = composeProfile(rehydrateProfileInput(cached.data))
        const verified = profile.identity.status === 'VERIFIED' ? 'Verified seller' : 'Unverified seller'
        const ratingPart =
          profile.ratings.state === 'OK' && profile.ratings.value
            ? `${profile.ratings.value.average.toFixed(1)}★ (${profile.ratings.value.count} verified purchases)`
            : ''
        const parts = [product?.store?.name, verified, `${profile.orders.lifetimeCompleted} completed orders`, ratingPart].filter(Boolean)
        description = `${truncateDescription(product?.description ?? null)} — ${parts.join(' · ')}`
      }
    } catch {
      // ignore
    }
  }

  const imageUrl = product?.images?.[0]?.url ?? product?.store?.logo ?? DEFAULT_OG_IMAGE
  const url = `${SITE_URL}/marketplace/product/${product?.slug ?? params.id}`

  return {
    title,
    description,
    alternates: {
      canonical: url,
    },
    openGraph: {
      title,
      description,
      url,
      type: 'website',
      images: imageUrl ? [{ url: imageUrl, width: 1200, height: 630, alt: product?.name ?? 'Product' }] : undefined,
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: imageUrl ? [imageUrl] : undefined,
    },
  }
}


export function generateViewport(): Viewport {
  return {
    themeColor: '#1e40af',
  }
}

export default async function ProductPage({ params }: { params: { id: string } }) {
  const product = await getProductInfo(params.id)

  if (!product) {
    return (
      <>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'Product',
              name: 'Product Not Found',
            }),
          }}
        />
        <ProductClient vendorProducts={[]} relatedProducts={[]} linkedServices={[]} />
      </>
    )
  }

  const productForJsonLd = {
    ...product,
    images: (product.images ?? []).map((img, i) => ({ ...img, id: String(i) })),
  }

  return (
    <>
      <ProductJsonLd product={productForJsonLd} />
      <BreadcrumbJsonLd
        items={[
          { name: 'Home', url: '/' },
          { name: 'Marketplace', url: '/marketplace' },
          { name: product?.name ?? 'Product', url: `/marketplace/product/${product?.slug ?? product?.id}` },
        ]}
      />
      <ProductClient vendorProducts={product.vendorProducts} relatedProducts={product.relatedProducts} linkedServices={product.linkedServices} />
    </>
  )
}