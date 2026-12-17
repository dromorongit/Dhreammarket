import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({ getPrisma: vi.fn() }))
vi.mock('@/lib/notifications', () => ({ createNotification: vi.fn().mockResolvedValue(undefined) }))

import { getPrisma } from '@/lib/prisma'
import { createNotification } from '@/lib/notifications'
import { runLowStockAlerts } from './low-stock-alerts'

const mockGetPrisma = vi.mocked(getPrisma)
const mockCreateNotification = vi.mocked(createNotification)

interface ProductState {
  id: string
  name: string
  stock: number
  reservedQuantity: number
  lowStockThreshold: number
  storeId: string
  lowStockAlertedAt: Date | null
}

interface VariantState {
  id: string
  productId: string
  stock: number
  reservedQuantity: number
  lowStockAlertedAt: Date | null
  color?: string | null
  size?: string | null
  age?: string | null
  sku?: string | null
}

function buildMockPrisma(overrides: {
  products?: ProductState[]
  variants?: VariantState[]
  stores?: { id: string; userId: string }[]
  vendorSettings?: { userId: string; notifyLowStock?: boolean }[]
} = {}) {
  const products = new Map(
    (overrides.products || []).map((p) => [p.id, { ...p }])
  )
  const variants = new Map(
    (overrides.variants || []).map((v) => [v.id, { ...v }])
  )
  const stores = new Map((overrides.stores || []).map((s) => [s.id, s]))
  const settings = new Map(
    (overrides.vendorSettings || []).map((s) => [
      s.userId,
      { notifyLowStock: s.notifyLowStock !== false },
    ])
  )

  function sqlOf(args: any[]): string {
    const strings = args[0]
    const values = args.slice(1)
    let sql = ''
    for (let i = 0; i < strings.length; i++) {
      sql += strings[i]
      if (i < values.length) sql += String(values[i])
    }
    return sql
  }

  function interpolatedValues(args: any[]): any[] {
    const out: any[] = []
    for (let i = 1; i < args.length; i++) {
      const v = args[i]
      if (Array.isArray(v)) out.push(...v)
      else out.push(v)
    }
    return out
  }

  const mockPrisma: any = {
    $queryRaw: vi.fn(async (...args: any[]) => {
      const sql = sqlOf(args)
      const normSql = sql.replace(/\s+/g, ' ')
      const isProductCandidates =
        normSql.includes('FROM products') && normSql.includes('NOT EXISTS')
      const isVariantCandidates = normSql.includes('FROM product_variants')
      const isProductClaim =
        normSql.includes('UPDATE "products" SET "lowStockAlertedAt" = now()')
      const isVariantClaim =
        normSql.includes(
          'UPDATE "product_variants" SET "lowStockAlertedAt" = now()'
        )

      if (isProductCandidates) {
        const rows: any[] = []
        for (const p of products.values()) {
          if (p.lowStockAlertedAt !== null) continue
          if ((p.stock - p.reservedQuantity) > p.lowStockThreshold) continue
          // Mirror the real query: skip products that have variants.
          let hasVariant = false
          for (const v of variants.values()) {
            if (v.productId === p.id) { hasVariant = true; break }
          }
          if (hasVariant) continue
          rows.push({
            id: p.id,
            name: p.name,
            stock: p.stock,
            reservedQuantity: p.reservedQuantity,
            lowStockThreshold: p.lowStockThreshold,
            storeId: p.storeId,
            productId: null,
            color: null,
            size: null,
            age: null,
            sku: null,
          })
        }
        return rows.sort((a, b) => a.id.localeCompare(b.id)).slice(0, 500)
      }

      if (isVariantCandidates) {
        const rows: any[] = []
        for (const v of variants.values()) {
          if (v.lowStockAlertedAt !== null) continue
          const product = products.get(v.productId)
          if (!product) continue
          if ((v.stock - v.reservedQuantity) > product.lowStockThreshold) continue
          rows.push({
            id: v.id,
            name: product.name,
            stock: v.stock,
            reservedQuantity: v.reservedQuantity,
            lowStockThreshold: product.lowStockThreshold,
            storeId: product.storeId,
            productId: v.productId,
            color: v.color ?? null,
            size: v.size ?? null,
            age: v.age ?? null,
            sku: v.sku ?? null,
          })
        }
        return rows.sort((a, b) => a.id.localeCompare(b.id)).slice(0, 500)
      }

      if (isProductClaim || isVariantClaim) {
        const ids = interpolatedValues(args).filter(
          (v): v is string =>
            typeof v === 'string' && (products.has(v) || variants.has(v))
        )
        const claimed: { id: string }[] = []
        const stamp = new Date()
        for (const id of ids) {
          const target = products.get(id) ?? variants.get(id)
          if (target && target.lowStockAlertedAt === null) {
            target.lowStockAlertedAt = stamp
            claimed.push({ id })
          }
        }
        return claimed
      }

      return []
    }),
    $executeRaw: vi.fn(async (...args: any[]) => {
      const sql = sqlOf(args)
      const normSql = sql.replace(/\s+/g, ' ')
      let count = 0
      if (normSql.includes('UPDATE "products" SET "lowStockAlertedAt" = NULL')) {
        for (const p of products.values()) {
          if (
            p.lowStockAlertedAt !== null &&
            (p.stock - p.reservedQuantity) > p.lowStockThreshold
          ) {
            p.lowStockAlertedAt = null
            count++
          }
        }
      } else if (
        normSql.includes('UPDATE "product_variants"') &&
        normSql.includes('SET "lowStockAlertedAt" = NULL')
      ) {
        for (const v of variants.values()) {
          const product = products.get(v.productId)
          const threshold = product ? product.lowStockThreshold : 0
          if (
            v.lowStockAlertedAt !== null &&
            (v.stock - v.reservedQuantity) > threshold
          ) {
            v.lowStockAlertedAt = null
            count++
          }
        }
      }
      return count
    }),
    store: {
      findMany: vi.fn(async ({ where }: any) => {
        const ids = where.id.in
        return ids
          .map((id: string) => stores.get(id))
          .filter(Boolean)
          .map((s) => ({ id: s!.id, userId: s!.userId }))
      }),
    },
    vendorSettings: {
      findMany: vi.fn(async ({ where }: any) => {
        const ids = where.userId.in
        return ids
          .map((userId: string) => ({ userId, setting: settings.get(userId) }))
          .filter((e) => e.setting)
          .map((e) => ({ userId: e.userId, notifyLowStock: e.setting.notifyLowStock }))
      }),
    },
  }
  mockPrisma.products = products
  mockPrisma.variants = variants
  return mockPrisma
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('runLowStockAlerts', () => {
  it('alerts a product without variants when stock is at or below threshold', async () => {
    const prisma = buildMockPrisma({
      products: [
        {
          id: 'prod_1',
          name: 'Widget',
          stock: 3,
          reservedQuantity: 0,
          lowStockThreshold: 5,
          storeId: 'store_1',
          lowStockAlertedAt: null,
        },
      ],
      stores: [{ id: 'store_1', userId: 'vendor_1' }],
      vendorSettings: [{ userId: 'vendor_1', notifyLowStock: true }],
    })
    mockGetPrisma.mockReturnValue(prisma)

    const result = await runLowStockAlerts()

    expect(result.products).toBe(1)
    expect(result.variants).toBe(0)
    expect(result.vendors).toBe(1)
    expect(mockCreateNotification).toHaveBeenCalledTimes(1)
    expect(mockCreateNotification.mock.calls[0][1]).toBe('LOW_STOCK')
    expect(mockCreateNotification.mock.calls[0][3]).toContain('Widget')
    expect(mockCreateNotification.mock.calls[0][3]).toContain('3 left')
  })

  it('does not re-alert an already-alerted product (no duplicates)', async () => {
    const prisma = buildMockPrisma({
      products: [
        {
          id: 'prod_1',
          name: 'Widget',
          stock: 3,
          reservedQuantity: 0,
          lowStockThreshold: 5,
          storeId: 'store_1',
          lowStockAlertedAt: new Date(),
        },
      ],
      stores: [{ id: 'store_1', userId: 'vendor_1' }],
      vendorSettings: [{ userId: 'vendor_1', notifyLowStock: true }],
    })
    mockGetPrisma.mockReturnValue(prisma)

    const result = await runLowStockAlerts()

    expect(result.products).toBe(0)
    expect(result.vendors).toBe(0)
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('does not alert products above threshold', async () => {
    const prisma = buildMockPrisma({
      products: [
        {
          id: 'prod_1',
          name: 'Widget',
          stock: 20,
          reservedQuantity: 0,
          lowStockThreshold: 5,
          storeId: 'store_1',
          lowStockAlertedAt: null,
        },
      ],
      stores: [{ id: 'store_1', userId: 'vendor_1' }],
      vendorSettings: [{ userId: 'vendor_1', notifyLowStock: true }],
    })
    mockGetPrisma.mockReturnValue(prisma)

    const result = await runLowStockAlerts()

    expect(result.products).toBe(0)
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('alerts each variant of a product independently, not the product itself', async () => {
    const prisma = buildMockPrisma({
      products: [
        {
          id: 'prod_1',
          name: 'T-Shirt',
          stock: 0,
          reservedQuantity: 0,
          lowStockThreshold: 5,
          storeId: 'store_1',
          lowStockAlertedAt: null,
        },
      ],
      variants: [
        {
          id: 'variant_red_large',
          productId: 'prod_1',
          stock: 1,
          reservedQuantity: 0,
          lowStockAlertedAt: null,
          color: 'Red',
          size: 'Large',
        },
        {
          id: 'variant_blue_small',
          productId: 'prod_1',
          stock: 4,
          reservedQuantity: 0,
          lowStockAlertedAt: null,
          color: 'Blue',
          size: 'Small',
        },
      ],
      stores: [{ id: 'store_1', userId: 'vendor_1' }],
      vendorSettings: [{ userId: 'vendor_1', notifyLowStock: true }],
    })
    mockGetPrisma.mockReturnValue(prisma)

    const result = await runLowStockAlerts()

    expect(result.products).toBe(0)
    expect(result.variants).toBe(2)
    expect(result.vendors).toBe(1)
    expect(mockCreateNotification).toHaveBeenCalledTimes(1)
    const message = mockCreateNotification.mock.calls[0][3]
    expect(message).toContain('T-Shirt — Red / Large')
    expect(message).toContain('T-Shirt — Blue / Small')
  })

  it('does not duplicate alerts for the same variant across runs', async () => {
    const prisma = buildMockPrisma({
      products: [
        {
          id: 'prod_1',
          name: 'T-Shirt',
          stock: 0,
          reservedQuantity: 0,
          lowStockThreshold: 5,
          storeId: 'store_1',
          lowStockAlertedAt: null,
        },
      ],
      variants: [
        {
          id: 'variant_1',
          productId: 'prod_1',
          stock: 1,
          reservedQuantity: 0,
          lowStockAlertedAt: null,
          color: 'Red',
        },
      ],
      stores: [{ id: 'store_1', userId: 'vendor_1' }],
      vendorSettings: [{ userId: 'vendor_1', notifyLowStock: true }],
    })
    mockGetPrisma.mockReturnValue(prisma)

    const r1 = await runLowStockAlerts()
    expect(r1.variants).toBe(1)
    expect(mockCreateNotification).toHaveBeenCalledTimes(1)

    const r2 = await runLowStockAlerts()
    expect(r2.variants).toBe(0)
    expect(mockCreateNotification).toHaveBeenCalledTimes(1)
  })

  it('resets alert state after restock and re-alerts when stock dips again', async () => {
    const prisma = buildMockPrisma({
      products: [
        {
          id: 'prod_1',
          name: 'Widget',
          stock: 0,
          reservedQuantity: 0,
          lowStockThreshold: 5,
          storeId: 'store_1',
          lowStockAlertedAt: null,
        },
      ],
      variants: [
        {
          id: 'variant_1',
          productId: 'prod_1',
          stock: 1,
          reservedQuantity: 0,
          lowStockAlertedAt: null,
        },
      ],
      stores: [{ id: 'store_1', userId: 'vendor_1' }],
      vendorSettings: [{ userId: 'vendor_1', notifyLowStock: true }],
    })
    mockGetPrisma.mockReturnValue(prisma)

    // First run: variant is low -> alerted
    const r1 = await runLowStockAlerts()
    expect(r1.variants).toBe(1)
    expect(r1.recovered).toBe(0)

    // Restock above threshold: second run clears (recovers), no new alert
    const variant = (prisma.variants as any).get('variant_1')
    variant.stock = 20
    const r2 = await runLowStockAlerts()
    expect(r2.recovered).toBe(1)
    expect(r2.variants).toBe(0)
    expect(mockCreateNotification).toHaveBeenCalledTimes(1)

    // Stock dips below threshold again: third run re-alerts (reset worked)
    variant.stock = 2
    const r3 = await runLowStockAlerts()
    expect(r3.variants).toBe(1)
    expect(mockCreateNotification).toHaveBeenCalledTimes(2)
  })

  it('respects reservedQuantity when computing available stock', async () => {
    const prisma = buildMockPrisma({
      products: [
        {
          id: 'prod_1',
          name: 'Widget',
          stock: 10,
          reservedQuantity: 6,
          lowStockThreshold: 5,
          storeId: 'store_1',
          lowStockAlertedAt: null,
        },
      ],
      stores: [{ id: 'store_1', userId: 'vendor_1' }],
      vendorSettings: [{ userId: 'vendor_1', notifyLowStock: true }],
    })
    mockGetPrisma.mockReturnValue(prisma)

    const result = await runLowStockAlerts()
    // available = 4 <= threshold 5 -> alerted
    expect(result.products).toBe(1)
    expect(mockCreateNotification.mock.calls[0][3]).toContain('4 left')
  })

  it('skips notification when vendor disabled low-stock alerts', async () => {
    const prisma = buildMockPrisma({
      products: [
        {
          id: 'prod_1',
          name: 'Widget',
          stock: 1,
          reservedQuantity: 0,
          lowStockThreshold: 5,
          storeId: 'store_1',
          lowStockAlertedAt: null,
        },
      ],
      stores: [{ id: 'store_1', userId: 'vendor_1' }],
      vendorSettings: [{ userId: 'vendor_1', notifyLowStock: false }],
    })
    mockGetPrisma.mockReturnValue(prisma)

    const result = await runLowStockAlerts()

    expect(result.products).toBe(1)
    expect(result.vendors).toBe(0)
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('caps items per vendor message and appends a "+N more" suffix', async () => {
    const products: ProductState[] = []
    for (let i = 0; i < 7; i++) {
      products.push({
        id: `prod_${i}`,
        name: `Product ${i}`,
        stock: 1,
        reservedQuantity: 0,
        lowStockThreshold: 5,
        storeId: 'store_1',
        lowStockAlertedAt: null,
      })
    }
    const prisma = buildMockPrisma({
      products,
      stores: [{ id: 'store_1', userId: 'vendor_1' }],
      vendorSettings: [{ userId: 'vendor_1', notifyLowStock: true }],
    })
    mockGetPrisma.mockReturnValue(prisma)

    const result = await runLowStockAlerts()

    expect(result.products).toBe(7)
    expect(result.vendors).toBe(1)
    expect(mockCreateNotification).toHaveBeenCalledTimes(1)
    const message = mockCreateNotification.mock.calls[0][3]
    expect(message).toContain('+2 more')
  })
})
