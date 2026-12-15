import { getPrisma } from '@/lib/prisma'
import { recordFulfillmentEvent } from '@/lib/fulfillment-events'
import { createAuditLog, captureBeforeAfter } from '@/lib/audit-log'
import { PrismaClient } from '@prisma/client'

// Client shape available inside a Prisma $transaction callback (connection/
// lifecycle methods are omitted). A full PrismaClient is assignable to it, so
// this type accepts both an injected transaction client and a standalone client.
type TxClient = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$use" | "$extends">

export interface ReservationItem {
  productId: string
  productVariantId?: string
  quantity: number
  availabilityType: 'IN_STOCK' | 'PREORDER' | 'BACKORDER'
}

export interface ReservationResult {
  success: boolean
  alreadyReserved?: boolean
  error?: string
  reservedItems?: Array<{ productId: string; productVariantId?: string; reserved: number }>
}

export interface ReleaseResult {
  success: boolean
  error?: string
  releasedItems?: Array<{ productId: string; productVariantId?: string; released: number }>
}

export async function reserveStock(
  orderId: string,
  items: ReservationItem[],
  createdBy?: string,
  tx?: PrismaClient
): Promise<ReservationResult> {
  const db = tx ?? getPrisma()

  try {
    const reservedItems: Array<{ productId: string; productVariantId?: string; reserved: number }> = []
    const beforeStockData: Array<{ productId: string; stock: number; reservedQuantity: number }> = []

    if (tx) {
      // Caller manages the transaction; run directly on the injected client.
      const claimed = await tx.$executeRaw`
        UPDATE "orders" SET "stockReservedAt" = now() WHERE id = ${orderId} AND "stockReservedAt" IS NULL
      `
      if (Number(claimed) === 0) {
        return { success: true, alreadyReserved: true }
      }
      await reserveItemsOnClient(tx, orderId, items, reservedItems, beforeStockData)
    } else {
      const outcome = await db.$transaction<ReservationResult>(async (tx) => {
        const claimed = await tx.$executeRaw`
          UPDATE "orders" SET "stockReservedAt" = now() WHERE id = ${orderId} AND "stockReservedAt" IS NULL
        `
        if (Number(claimed) === 0) {
          return { success: true, alreadyReserved: true }
        }
        await reserveItemsOnClient(tx, orderId, items, reservedItems, beforeStockData)
        return { success: true }
      })
      if (outcome.alreadyReserved) {
        return { success: true, alreadyReserved: true }
      }
    }

    for (let i = 0; i < reservedItems.length; i++) {
      const reservedItem = reservedItems[i]
      const beforeData = beforeStockData[i]

      recordFulfillmentEvent(orderId, 'STOCK_RESERVED', createdBy, {
        productName: reservedItem.productId,
        description: `Reserved ${reservedItem.reserved} units of stock.`,
      }).catch(err => {
        console.error('Failed to record reservation event:', err)
      })

      createAuditLog({
        userId: createdBy || orderId,
        userRole: 'SYSTEM',
        action: 'STOCK_RESERVED',
        entityType: 'PRODUCT',
        entityId: reservedItem.productId,
        beforeData: { stock: beforeData.stock, reservedQuantity: beforeData.reservedQuantity },
        afterData: { stock: beforeData.stock, reservedQuantity: beforeData.reservedQuantity + reservedItem.reserved },
      }).catch(err => console.error('Failed to create audit log:', err))
    }

    return { success: true, reservedItems }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to reserve stock',
    }
  }
}

async function reserveItemsOnClient(
  client: TxClient,
  orderId: string,
  items: ReservationItem[],
  reservedItems: Array<{ productId: string; productVariantId?: string; reserved: number }>,
  beforeStockData: Array<{ productId: string; stock: number; reservedQuantity: number }>
): Promise<void> {
  for (const item of items) {
    if (item.availabilityType !== 'IN_STOCK') {
      continue
    }

    const productResult = await client.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
      SELECT stock, "reservedQuantity" FROM products WHERE id = ${item.productId} FOR UPDATE
    `
    const product = productResult[0]

    if (!product) {
      throw new Error(`Product ${item.productId} not found`)
    }

    beforeStockData.push({ productId: item.productId, stock: product.stock, reservedQuantity: product.reservedQuantity })

    const availableStock = product.stock - product.reservedQuantity

    if (availableStock < item.quantity) {
      throw new Error(
        `Insufficient available stock for product ${item.productId}. ` +
        `Available: ${availableStock}, Requested: ${item.quantity}`
      )
    }

    if (item.productVariantId) {
      const variantResult = await client.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
        SELECT stock, "reservedQuantity" FROM product_variants WHERE id = ${item.productVariantId} FOR UPDATE
      `
      const variant = variantResult[0]

      if (variant) {
        const availableVariantStock = variant.stock - variant.reservedQuantity
        if (availableVariantStock < item.quantity) {
          throw new Error(
            `Insufficient variant stock for ${item.productVariantId}. ` +
            `Available: ${availableVariantStock}, Requested: ${item.quantity}`
          )
        }

        await client.productVariant.update({
          where: { id: item.productVariantId },
          data: { reservedQuantity: { increment: item.quantity } },
        })
      }
    }

    await client.product.update({
      where: { id: item.productId },
      data: { reservedQuantity: { increment: item.quantity } },
    })

    reservedItems.push({
      productId: item.productId,
      productVariantId: item.productVariantId,
      reserved: item.quantity,
    })
  }
}

export async function releaseStock(
  orderId: string,
  createdBy?: string,
  productIds?: string[]
): Promise<ReleaseResult> {
  const prisma = getPrisma()

  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            product: true,
            productVariant: true,
          },
        },
      },
    })

    if (!order) {
      return { success: false, error: 'Order not found' }
    }

    const releasedItems: Array<{ productId: string; productVariantId?: string; released: number; beforeData?: { stock: number; reservedQuantity: number } }> = []

    await prisma.$transaction(async (tx) => {
      // Idempotency guard: clear the reservation flag atomically. If no
      // active reservation exists (stockReservedAt already NULL), zero rows
      // are updated and we bail out without releasing again.
      const cleared = await tx.$executeRaw`
        UPDATE "orders" SET "stockReservedAt" = NULL WHERE id = ${orderId} AND "stockReservedAt" IS NOT NULL
      `
      if (Number(cleared) === 0) {
        return { success: true, releasedItems: [] }
      }

      for (const item of order.items) {
        if (productIds && !productIds.includes(item.productId)) {
          continue
        }

        const availabilityType = item.availabilityType || 'IN_STOCK'
        if (availabilityType !== 'IN_STOCK') {
          continue
        }

        const product = await tx.product.findUnique({
          where: { id: item.productId },
        })

        if (product && product.reservedQuantity > 0) {
          const releaseQuantity = Math.min(product.reservedQuantity, item.quantity)

          if (releaseQuantity > 0) {
            const beforeReserved = product.reservedQuantity
            const newReserved = product.reservedQuantity - releaseQuantity
            await tx.product.update({
              where: { id: item.productId },
              data: { reservedQuantity: Math.max(0, newReserved) },
            })

            releasedItems.push({
              productId: item.productId,
              productVariantId: item.productVariantId || undefined,
              released: releaseQuantity,
              beforeData: { stock: product.stock, reservedQuantity: beforeReserved },
            })
          }
        }

        if (item.productVariantId) {
          const variant = await tx.productVariant.findUnique({
            where: { id: item.productVariantId },
          })

          if (variant && variant.reservedQuantity > 0) {
            const releaseQuantity = Math.min(variant.reservedQuantity, item.quantity)

            if (releaseQuantity > 0) {
              const newVariantReserved = variant.reservedQuantity - releaseQuantity
              await tx.productVariant.update({
                where: { id: item.productVariantId },
                data: { reservedQuantity: Math.max(0, newVariantReserved) },
              })

              const existingIndex = releasedItems.findIndex(
                (i) => i.productId === item.productId && i.productVariantId === item.productVariantId
              )
              if (existingIndex >= 0) {
                releasedItems[existingIndex].released += releaseQuantity
              } else {
                releasedItems.push({
                  productId: item.productId,
                  productVariantId: item.productVariantId,
                  released: releaseQuantity,
                })
              }
            }
          }
        }
      }
    })

    for (const releasedItem of releasedItems) {
      recordFulfillmentEvent(orderId, 'STOCK_RELEASED', createdBy, {
        productName: releasedItem.productId,
        description: `Released ${releasedItem.released} units of reserved stock.`,
      }).catch(err => {
        console.error('Failed to record release event:', err)
      })

      if (releasedItem.beforeData) {
        createAuditLog({
          userId: createdBy || orderId,
          userRole: 'SYSTEM',
          action: 'STOCK_RELEASED',
          entityType: 'PRODUCT',
          entityId: releasedItem.productId,
          beforeData: { stock: releasedItem.beforeData.stock, reservedQuantity: releasedItem.beforeData.reservedQuantity },
          afterData: { stock: releasedItem.beforeData.stock, reservedQuantity: releasedItem.beforeData.reservedQuantity - releasedItem.released },
        }).catch(err => console.error('Failed to create audit log:', err))
      }
    }

    return { success: true, releasedItems }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to release stock',
    }
  }
}

export async function getAvailableQuantity(
  productId: string,
  variantId?: string
): Promise<number> {
  const prisma = getPrisma()

  const product = await prisma.product.findUnique({
    where: { id: productId },
  })

  if (!product) {
    return 0
  }

  if (variantId) {
    const variant = await prisma.productVariant.findUnique({
      where: { id: variantId },
    })

    if (!variant) {
      return product.stock - product.reservedQuantity
    }

    return variant.stock - variant.reservedQuantity
  }

  return product.stock - product.reservedQuantity
}

export async function validateStockAvailability(
  items: Array<{
    productId: string
    productVariantId?: string
    quantity: number
    availabilityType: 'IN_STOCK' | 'PREORDER' | 'BACKORDER'
  }>
): Promise<{ valid: boolean; error?: string }> {
  const prisma = getPrisma()

  for (const item of items) {
    if (item.availabilityType !== 'IN_STOCK') {
      continue
    }

    const available = await getAvailableQuantity(item.productId, item.productVariantId)

    if (available < item.quantity) {
      const product = await prisma.product.findUnique({
        where: { id: item.productId },
        select: { name: true },
      })

      return {
        valid: false,
        error: `Insufficient available stock for ${product?.name || 'product'}. Available: ${available}`,
      }
    }
  }

  return { valid: true }
}

export async function getVendorStockMetrics(
  vendorId: string
): Promise<{
  totalPhysicalStock: number
  totalReservedStock: number
  totalAvailableStock: number
}> {
  const prisma = getPrisma()

  const store = await prisma.store.findUnique({
    where: { userId: vendorId },
    include: {
      products: true,
    },
  })

  if (!store) {
    return { totalPhysicalStock: 0, totalReservedStock: 0, totalAvailableStock: 0 }
  }

  let totalPhysicalStock = 0
  let totalReservedStock = 0

  for (const product of store.products) {
    totalPhysicalStock += product.stock
    totalReservedStock += product.reservedQuantity
  }

  const totalAvailableStock = totalPhysicalStock - totalReservedStock

  return { totalPhysicalStock, totalReservedStock, totalAvailableStock }
}

export async function getProductReservationMetrics(
  productId: string
): Promise<{
  currentStock: number
  reservedQuantity: number
  availableQuantity: number
}> {
  const prisma = getPrisma()

  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { stock: true, reservedQuantity: true },
  })

  if (!product) {
    return { currentStock: 0, reservedQuantity: 0, availableQuantity: 0 }
  }

  return {
    currentStock: product.stock,
    reservedQuantity: product.reservedQuantity,
    availableQuantity: product.stock - product.reservedQuantity,
  }
}

export async function consumeInventory(
  orderId: string,
  createdBy?: string
): Promise<{ success: boolean; error?: string; consumedItems?: Array<{ productId: string; variantId?: string; quantity: number; timestamp: Date }> }> {
  const prisma = getPrisma()

  try {
    return await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          items: {
            include: {
              product: true,
              productVariant: true,
            },
          },
        },
      })

      if (!order) {
        return { success: false, error: 'Order not found' }
      }

      if (order.orderType !== 'NORMAL') {
        return { success: true, consumedItems: [] }
      }

      if (order.inventoryConsumedAt) {
        return { success: true, consumedItems: [] }
      }

      // Capture whether this order actually reserved stock BEFORE we clear the
      // flag on the update below. Orders that never reserved (e.g. fully
      // wallet-paid NORMAL orders that skipped reserveStock) should only
      // decrement real stock, not reservedQuantity.
      const hadReservation = !!order.stockReservedAt

      const consumedItems: Array<{ productId: string; variantId?: string; quantity: number; timestamp: Date }> = []
      const beforeStockData: Array<{ productId: string; stock: number; reservedQuantity: number }> = []
      const timestamp = new Date()

      for (const item of order.items) {
        const availabilityType = item.availabilityType || 'IN_STOCK'
        if (availabilityType !== 'IN_STOCK') {
          continue
        }

        const productResult = await tx.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
          SELECT stock, "reservedQuantity" FROM products WHERE id = ${item.productId} FOR UPDATE
        `
        const product = productResult[0]

        if (!product) {
          throw new Error(`Product ${item.productId} not found for inventory consumption`)
        }

        beforeStockData.push({ productId: item.productId, stock: product.stock, reservedQuantity: product.reservedQuantity })

        if (hadReservation) {
          // Order reserved stock: decrement both real stock and reservedQuantity.
          if (product.reservedQuantity < item.quantity) {
            throw new Error(
              `Insufficient reserved stock for product ${item.productId}. ` +
              `Reserved: ${product.reservedQuantity}, Required: ${item.quantity}`
            )
          }
          const newStock = product.stock - item.quantity
          const newReserved = product.reservedQuantity - item.quantity

          if (newStock < 0) {
            throw new Error(
              `Insufficient stock for product ${item.productId}. ` +
              `Current stock: ${product.stock}, Required: ${item.quantity}`
            )
          }

          if (newReserved < 0) {
            throw new Error(
              `Insufficient reserved quantity for product ${item.productId}. ` +
              `Current reserved: ${product.reservedQuantity}, Required: ${item.quantity}`
            )
          }

          if (item.productVariantId) {
            const variantResult = await tx.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
              SELECT stock, "reservedQuantity" FROM product_variants WHERE id = ${item.productVariantId} FOR UPDATE
            `
            const variant = variantResult[0]

            if (variant) {
              const newVariantStock = variant.stock - item.quantity
              const newVariantReserved = variant.reservedQuantity - item.quantity

              if (newVariantStock < 0 || newVariantReserved < 0) {
                throw new Error(
                  `Insufficient variant stock/reserved for variant ${item.productVariantId}`
                )
              }

              await tx.productVariant.update({
                where: { id: item.productVariantId },
                data: {
                  stock: newVariantStock,
                  reservedQuantity: newVariantReserved,
                },
              })
            }
          }

          await tx.product.update({
            where: { id: item.productId },
            data: {
              stock: newStock,
              reservedQuantity: newReserved,
            },
          })
        } else {
          // Order never reserved stock: decrement real stock only, leaving
          // reservedQuantity untouched so another order's reservation is not
          // misattributed to this consumption.
          const newStock = product.stock - item.quantity

          if (newStock < 0) {
            throw new Error(
              `Insufficient stock for product ${item.productId}. ` +
              `Current stock: ${product.stock}, Required: ${item.quantity}`
            )
          }

          if (item.productVariantId) {
            const variantResult = await tx.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
              SELECT stock, "reservedQuantity" FROM product_variants WHERE id = ${item.productVariantId} FOR UPDATE
            `
            const variant = variantResult[0]

            if (variant) {
              const newVariantStock = variant.stock - item.quantity

              if (newVariantStock < 0) {
                throw new Error(
                  `Insufficient variant stock for variant ${item.productVariantId}. ` +
                  `Current stock: ${variant.stock}, Required: ${item.quantity}`
                )
              }

              await tx.productVariant.update({
                where: { id: item.productVariantId },
                data: { stock: newVariantStock },
              })
            }
          }

          await tx.product.update({
            where: { id: item.productId },
            data: { stock: newStock },
          })
        }

        consumedItems.push({
          productId: item.productId,
          variantId: item.productVariantId || undefined,
          quantity: item.quantity,
          timestamp,
        })
      }

      await tx.order.update({
        where: { id: orderId },
        data: { inventoryConsumedAt: timestamp, stockReservedAt: null },
      })

      for (let i = 0; i < consumedItems.length; i++) {
        const consumedItem = consumedItems[i]
        const beforeData = beforeStockData[i]

        createAuditLog({
          userId: createdBy || orderId,
          userRole: 'SYSTEM',
          action: 'INVENTORY_CONSUMED',
          entityType: 'PRODUCT',
          entityId: consumedItem.productId,
          beforeData: { stock: beforeData.stock, reservedQuantity: beforeData.reservedQuantity },
          afterData: { stock: beforeData.stock - consumedItem.quantity, reservedQuantity: beforeData.reservedQuantity - consumedItem.quantity },
        }).catch(err => console.error('Failed to create audit log:', err))
      }

      return { success: true, consumedItems }
    })
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to consume inventory',
    }
  }
}

export interface ManualSaleConsumeResult {
  success: boolean
  error?: string
  consumedItems?: Array<{ productId: string; productVariantId?: string; quantity: number; timestamp: Date }>
}

/**
 * Consume stock for a vendor-recorded manual (off-platform) order.
 * Reuses the SELECT ... FOR UPDATE pattern from consumeInventory.
 * Manual orders never backorder: if any line is short, the whole sale is rejected.
 * Sets Order.inventoryConsumedAt and writes audit log entries.
 */
export async function consumeManualSaleStock(
  tx: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$use" | "$extends">,
  items: Array<{ productId: string; productVariantId?: string; quantity: number }>,
  orderId: string
): Promise<ManualSaleConsumeResult> {
  const timestamp = new Date()
  const consumedItems: Array<{ productId: string; productVariantId?: string; quantity: number; timestamp: Date }> = []
  const beforeProductData: Array<{ productId: string; stock: number; reservedQuantity: number }> = []
  const beforeVariantData: Array<{ productVariantId: string; stock: number; reservedQuantity: number } | null> = []

  try {
    // Phase 1: validate stock for all items (all-or-nothing, no backorders)
    for (const item of items) {
      const productResult = await tx.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
        SELECT stock, "reservedQuantity" FROM products WHERE id = ${item.productId} FOR UPDATE
      `
      const product = productResult[0]
      if (!product) {
        throw new Error(`Product ${item.productId} not found`)
      }
      const available = product.stock - product.reservedQuantity
      if (available < item.quantity) {
        throw new Error(
          `Insufficient stock for product ${item.productId}. Available: ${available}, Required: ${item.quantity}`
        )
      }
      beforeProductData.push({ productId: item.productId, stock: product.stock, reservedQuantity: product.reservedQuantity })

      if (item.productVariantId) {
        const variantResult = await tx.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
          SELECT stock, "reservedQuantity" FROM product_variants WHERE id = ${item.productVariantId} FOR UPDATE
        `
        const variant = variantResult[0]
        if (!variant) {
          throw new Error(`Variant ${item.productVariantId} not found`)
        }
        const variantAvailable = variant.stock - variant.reservedQuantity
        if (variantAvailable < item.quantity) {
          throw new Error(
            `Insufficient variant stock for variant ${item.productVariantId}. Available: ${variantAvailable}, Required: ${item.quantity}`
          )
        }
        beforeVariantData.push({ productVariantId: item.productVariantId, stock: variant.stock, reservedQuantity: variant.reservedQuantity })
      } else {
        beforeVariantData.push(null)
      }
    }

    // Phase 2: all items have sufficient stock — decrement atomically
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      const pData = beforeProductData[i]
      const vData = beforeVariantData[i]
      const newStock = pData.stock - item.quantity
      const newReserved = pData.reservedQuantity - item.quantity

      await tx.product.update({
        where: { id: item.productId },
        data: { stock: newStock, reservedQuantity: newReserved },
      })

      if (item.productVariantId && vData) {
        await tx.productVariant.update({
          where: { id: item.productVariantId },
          data: {
            stock: vData.stock - item.quantity,
            reservedQuantity: vData.reservedQuantity - item.quantity,
          },
        })
      }

      consumedItems.push({
        productId: item.productId,
        productVariantId: item.productVariantId || undefined,
        quantity: item.quantity,
        timestamp,
      })
    }

    await tx.order.update({
      where: { id: orderId },
      data: { inventoryConsumedAt: timestamp },
    })

    for (let i = 0; i < consumedItems.length; i++) {
      const consumedItem = consumedItems[i]
      const pData = beforeProductData[i]
      createAuditLog({
        userId: orderId,
        userRole: 'SYSTEM',
        action: 'INVENTORY_CONSUMED',
        entityType: 'PRODUCT',
        entityId: consumedItem.productId,
        beforeData: { stock: pData.stock, reservedQuantity: pData.reservedQuantity },
        afterData: { stock: pData.stock - consumedItem.quantity, reservedQuantity: pData.reservedQuantity - consumedItem.quantity },
      }).catch(err => console.error('Failed to create audit log:', err))
    }

    return { success: true, consumedItems }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Failed to consume manual sale stock' }
  }
}

/**
 * Restore stock for a cancelled manual order. Idempotent: no-op if
 * inventoryConsumedAt is null (never consumed or already restored).
 * Increments stock back and writes audit log entries.
 */
export async function restoreManualSaleStock(
  tx: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$use" | "$extends"> | null,
  orderId: string
): Promise<{ success: boolean; error?: string }> {
  const prisma = tx ?? getPrisma()

  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: {
            product: true,
            productVariant: true,
          },
        },
      },
    })

    if (!order) {
      return { success: false, error: 'Order not found' }
    }

    // Idempotent: no-op if inventory was never consumed or already restored
    if (!order.inventoryConsumedAt) {
      return { success: true }
    }

    const run = async (t: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$use" | "$extends">) => {
      for (const item of order.items) {
        const availabilityType = item.availabilityType || 'IN_STOCK'
        if (availabilityType !== 'IN_STOCK') {
          continue
        }

        const productResult = await t.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
          SELECT stock, "reservedQuantity" FROM products WHERE id = ${item.productId} FOR UPDATE
        `
        const product = productResult[0]
        if (!product) continue

        await t.product.update({
          where: { id: item.productId },
          data: {
            stock: product.stock + item.quantity,
            reservedQuantity: product.reservedQuantity + item.quantity,
          },
        })

        if (item.productVariantId) {
          const variantResult = await t.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
            SELECT stock, "reservedQuantity" FROM product_variants WHERE id = ${item.productVariantId} FOR UPDATE
          `
          const variant = variantResult[0]
          if (variant) {
            await t.productVariant.update({
              where: { id: item.productVariantId },
              data: {
                stock: variant.stock + item.quantity,
                reservedQuantity: variant.reservedQuantity + item.quantity,
              },
            })
          }
        }
      }

      await t.order.update({
        where: { id: orderId },
        data: { inventoryConsumedAt: null },
      })
    }

    if (tx) {
      await run(tx)
    } else {
      await prisma.$transaction(run)
    }

    for (const item of order.items) {
      const availabilityType = item.availabilityType || 'IN_STOCK'
      if (availabilityType !== 'IN_STOCK') continue
      createAuditLog({
        userId: orderId,
        userRole: 'SYSTEM',
        action: 'STOCK_RELEASED',
        entityType: 'PRODUCT',
        entityId: item.productId,
        beforeData: { restoredQuantity: item.quantity },
        afterData: { restoredQuantity: item.quantity },
      }).catch(err => console.error('Failed to create audit log:', err))
    }

    return { success: true }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Failed to restore manual sale stock' }
  }
}