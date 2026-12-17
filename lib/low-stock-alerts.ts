import { getPrisma } from '@/lib/prisma'
import { createNotification } from '@/lib/notifications'

const MAX_ITEMS_PER_RUN = 500
const MAX_ITEMS_PER_VENDOR_MESSAGE = 5

function unique<T extends string | number | symbol>(items: T[]): T[] {
  const seen: Record<T, true> = {} as Record<T, true>
  const out: T[] = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!seen[item]) {
      seen[item] = true
      out.push(item)
    }
  }
  return out
}

interface LowStockItem {
  kind: 'product' | 'variant'
  id: string
  productId: string | null
  name: string
  variantLabel: string | null
  stock: number
  reservedQuantity: number
  lowStockThreshold: number
  storeId: string
}

interface LowStockRawRow {
  id: string
  name: string
  stock: number
  reservedQuantity: number
  lowStockThreshold: number
  storeId: string
  productId: string | null
  color: string | null
  size: string | null
  age: string | null
  sku: string | null
}

function variantLabel(row: LowStockRawRow): string | null {
  const parts = [row.color, row.size, row.age, row.sku].filter((v) => v != null && v !== '')
  return parts.length > 0 ? parts.join(' / ') : null
}

function toItem(row: LowStockRawRow): LowStockItem {
  return {
    kind: row.productId ? 'variant' : 'product',
    id: row.id,
    productId: row.productId,
    name: row.name,
    variantLabel: variantLabel(row),
    stock: Number(row.stock),
    reservedQuantity: Number(row.reservedQuantity),
    lowStockThreshold: Number(row.lowStockThreshold),
    storeId: row.storeId,
  }
}

export async function runLowStockAlerts() {
  const prisma = getPrisma()

  // 1. Product-level candidates: products without variants. Variant stock is
  // tracked independently in product_variants, so product.stock is not the
  // source of truth there; those products are handled per variant instead.
  const productRows = await prisma.$queryRaw<Array<LowStockRawRow>>`
    SELECT p.id, p.name, p.stock, p."reservedQuantity", p."lowStockThreshold", p."storeId",
           NULL::text AS "productId", NULL::text AS color, NULL::text AS size,
           NULL::text AS age, NULL::text AS sku
    FROM products p
    WHERE (p.stock - p."reservedQuantity") <= p."lowStockThreshold"
      AND p."lowStockAlertedAt" IS NULL
      AND NOT EXISTS (SELECT 1 FROM product_variants pv WHERE pv."productId" = p.id)
    ORDER BY p.id ASC
    LIMIT ${MAX_ITEMS_PER_RUN}
  `
  const productCandidates = productRows.map(toItem)

  // 2. Variant-level candidates: variants whose available stock is at or below
  // their parent product's lowStockThreshold. Each variant is alerted
  // independently; the parent product itself is not alerted when it has
  // variants.
  const variantRows = await prisma.$queryRaw<Array<LowStockRawRow>>`
    SELECT pv.id AS id, p.name AS name, pv.stock AS stock, pv."reservedQuantity" AS "reservedQuantity",
           p."lowStockThreshold" AS "lowStockThreshold", p."storeId" AS "storeId",
           pv."productId" AS "productId", pv.color AS color, pv.size AS size,
           pv.age AS age, pv.sku AS sku
    FROM product_variants pv
    JOIN products p ON p.id = pv."productId"
    WHERE (pv.stock - pv."reservedQuantity") <= p."lowStockThreshold"
      AND pv."lowStockAlertedAt" IS NULL
    ORDER BY pv.id ASC
    LIMIT ${MAX_ITEMS_PER_RUN}
  `
  const variantCandidates = variantRows.map(toItem)

  // 3. Atomic claim: only unclaimed items are alerted this run. Products and
  // variants are disjoint sets, so there is no double alerting across them.
  const claim = async (table: 'products' | 'product_variants', ids: string[]) => {
    if (ids.length === 0) return []
    return prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "${table}"
      SET "lowStockAlertedAt" = now()
      WHERE "id" IN (${ids}) AND "lowStockAlertedAt" IS NULL
      RETURNING "id"
    `
  }

  const productClaimableIds = productCandidates.map((p) => p.id)
  const variantClaimableIds = variantCandidates.map((p) => p.id)

  const [claimedProducts, claimedVariants] = await Promise.all([
    claim('products', productClaimableIds),
    claim('product_variants', variantClaimableIds),
  ])

  const claimedProductIds = new Set<string>()
  for (let i = 0; i < claimedProducts.length; i++) {
    claimedProductIds.add(claimedProducts[i].id)
  }
  const claimedVariantIds = new Set<string>()
  for (let i = 0; i < claimedVariants.length; i++) {
    claimedVariantIds.add(claimedVariants[i].id)
  }

  const claimedItems: LowStockItem[] = [
    ...productCandidates.filter((p) => claimedProductIds.has(p.id)),
    ...variantCandidates.filter((p) => claimedVariantIds.has(p.id)),
  ]

  // 4. Recovery: clear alert state for items back above threshold so a future
  // dip triggers a fresh alert (reset after restock).
  let recovered = 0
  const productRecovery = await prisma.$executeRaw`
    UPDATE "products"
    SET "lowStockAlertedAt" = NULL
    WHERE "lowStockAlertedAt" IS NOT NULL
      AND (stock - "reservedQuantity") > "lowStockThreshold"
  `
  recovered += Number(productRecovery)

  const variantRecovery = await prisma.$executeRaw`
    UPDATE "product_variants" pv
    SET "lowStockAlertedAt" = NULL
    WHERE pv."lowStockAlertedAt" IS NOT NULL
      AND (pv.stock - pv."reservedQuantity") > (
        SELECT p."lowStockThreshold" FROM products p WHERE p.id = pv."productId"
      )
  `
  recovered += Number(variantRecovery)

  // 5. Group claimed items by the store's vendor user and notify.
  let vendors = 0
  const failed: string[] = []

  if (claimedItems.length > 0) {
    const storeIds = unique(claimedItems.map((p) => p.storeId))
    const stores = await prisma.store.findMany({
      where: { id: { in: storeIds } },
      select: { id: true, userId: true },
    })
    const storeVendor = new Map<string, string>()
    for (let i = 0; i < stores.length; i++) {
      storeVendor.set(stores[i].id, stores[i].userId)
    }

    const vendorIds = unique(stores.map((s) => s.userId))
    const settings = await prisma.vendorSettings.findMany({
      where: { userId: { in: vendorIds } },
      select: { userId: true, notifyLowStock: true },
    })
    const notifyEnabled = new Map<string, boolean>()
    for (let i = 0; i < settings.length; i++) {
      notifyEnabled.set(settings[i].userId, settings[i].notifyLowStock !== false)
    }

    const byVendor = new Map<string, Array<LowStockItem>>()
    const vendorOrder: string[] = []
    for (const item of claimedItems) {
      const userId = storeVendor.get(item.storeId)
      if (!userId) continue
      let list = byVendor.get(userId)
      if (!list) {
        list = []
        byVendor.set(userId, list)
        vendorOrder.push(userId)
      }
      list.push(item)
    }

    for (let i = 0; i < vendorOrder.length; i++) {
      const userId = vendorOrder[i]
      const products = byVendor.get(userId)!
      try {
        if (notifyEnabled.get(userId) === false) continue

        const listed = products.slice(0, MAX_ITEMS_PER_VENDOR_MESSAGE)
        const more = products.length - MAX_ITEMS_PER_VENDOR_MESSAGE
        const items = listed
          .map((p: LowStockItem) => {
            const label = p.variantLabel ? `${p.name} — ${p.variantLabel}` : p.name
            const available = p.stock - p.reservedQuantity
            return `${label} (${available <= 0 ? 'out of stock' : available + ' left'})`
          })
          .join(', ')
        const suffix = more > 0 ? ` +${more} more` : ''

        await createNotification(
          userId,
          'LOW_STOCK',
          'Low stock alert',
          `Low stock: ${items}${suffix}. Restock soon to avoid selling out.`
        )
        vendors++
      } catch (err) {
        console.error(`[Low Stock Alerts] Failed to notify vendor ${userId}:`, err)
        failed.push(userId)
      }
    }
  }

  return {
    products: claimedProducts.length,
    variants: claimedVariants.length,
    vendors,
    recovered,
    failed: failed.length,
  }
}
