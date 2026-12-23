import { getPrisma } from '@/lib/prisma'
import { orderDisplayNumber } from '@/lib/manual-orders'
import {
  PUBLIC_ORDER_ITEM_SELECT,
  PUBLIC_ORDER_SELECT,
} from '@/lib/public-selects'

const RECEIPT_TOKEN_REGEX = /^[0-9a-f]{32}$/

export interface ReceiptItem {
  productId: string
  name: string
  variantLabel: string | null
  quantity: number
  unitPrice: number
  lineTotal: number
  linkedService: {
    id: string
    slug: string
    title: string
    label: string
  } | null
}

export interface ReceiptDTO {
  storeName: string
  storeSlug: string
  storeLogo: string | null
  storeContact: string | null
  displayNumber: string
  createdAt: string
  items: ReceiptItem[]
  subtotal: number
  deliveryFee: number
  total: number
  currency: string
  paymentStatus: 'PAID' | 'UNPAID'
  paymentMethod: string | null
  status: string
  customerFirstName: string | null
}

function variantLabel(variant: { color?: string | null; size?: string | null; age?: string | null } | null): string | null {
  if (!variant) return null
  const parts = [variant.color, variant.size, variant.age].filter(Boolean)
  return parts.length > 0 ? parts.join(' / ') : null
}

export async function getReceiptByToken(token: string): Promise<ReceiptDTO | null> {
  if (!RECEIPT_TOKEN_REGEX.test(token)) {
    return null
  }

  const prisma = getPrisma()

  const order = await prisma.order.findFirst({
    where: {
      receiptToken: token,
      source: 'MANUAL',
    },
    // The receipt is public: the token is the only gate. Every field is
    // selected on purpose, because an `include` would ship the vendor's cost
    // price and the delivery cost to an anonymous browser.
    select: {
      ...PUBLIC_ORDER_SELECT,
      vendorCustomer: {
        select: {
          store: {
            select: {
              name: true,
              slug: true,
              logo: true,
              mainPhoneNumber: true,
              whatsappNumber: true,
            },
          },
        },
      },
      items: {
        select: {
          ...PUBLIC_ORDER_ITEM_SELECT,
          productId: true,
          product: {
            select: {
              name: true,
            },
          },
          productVariant: {
            select: {
              color: true,
              size: true,
              age: true,
            },
          },
        },
      },
    },
  })

  if (!order) {
    return null
  }

  const store = order.vendorCustomer?.store
  const customerFirstName = order.customerFirstName || null
  const paymentStatus: 'PAID' | 'UNPAID' = order.paymentStatus === 'PAID' ? 'PAID' : 'UNPAID'
  const paymentMethod = paymentStatus === 'PAID' ? order.paymentMethod : null

  // Store public contact: prefer whatsapp, fall back to main phone.
  const storeContact = store?.whatsappNumber || store?.mainPhoneNumber || null

  // Attach the linked (booking-enabled) service, if any, to each ordered product
  // so the receipt can surface a "Book your service" prompt after payment.
  const productIds = [...new Set(order.items.map((i) => i.productId).filter(Boolean))]
  const links = productIds.length
    ? await getPrisma().productServiceLink.findMany({
        where: { productId: { in: productIds } },
        select: { productId: true, label: true, service: { select: { id: true, slug: true, title: true } } },
      })
    : []
  const linkByProduct = new Map<string, { id: string; slug: string; title: string; label: string }>()
  for (const l of links) {
    linkByProduct.set(l.productId, {
      id: l.service.id,
      slug: l.service.slug,
      title: l.service.title,
      label: l.label,
    })
  }

  return {
    storeName: store?.name ?? '',
    storeSlug: store?.slug ?? '',
    storeLogo: store?.logo ?? null,
    storeContact,
    displayNumber: orderDisplayNumber(order.id),
    createdAt: order.createdAt.toISOString(),
    items: order.items.map((item) => ({
      name: item.product.name,
      variantLabel: variantLabel(item.productVariant),
      quantity: item.quantity,
      unitPrice: item.price,
      lineTotal: item.price * item.quantity,
      productId: item.productId,
      linkedService: linkByProduct.get(item.productId) ?? null,
    })),
    subtotal: order.subtotal ?? 0,
    deliveryFee: order.shipping ?? 0,
    total: order.total,
    currency: 'GHS',
    paymentStatus,
    paymentMethod,
    status: order.status,
    customerFirstName,
  }
}
