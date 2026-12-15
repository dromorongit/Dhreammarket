import { NextRequest, NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyToken } from '@/lib/auth-middleware'
import { initializePaystackPayment, isPaystackConfigured } from '@/lib/paystack'
import { sendOrderConfirmationEmail } from '@/lib/email'
import { canSendCustomerEmail } from '@/lib/notification-preferences'
import { createNotification, formatNotificationMessage } from '@/lib/notifications'
import { recordFulfillmentEvent } from '@/lib/fulfillment-events'
import { getCommissionRate } from '@/lib/revenue'
import { SITE_URL, PAYSTACK_FEE_PERCENTAGE } from '@/lib/site-config'
import crypto from 'crypto'
import { rateLimit } from '@/lib/rate-limit'
import { getUnitPrice } from '@/lib/pricing'
import { PUBLIC_VARIANT_SELECT } from '@/lib/public-selects'
import { reserveStock, releaseStock } from '@/lib/stock-reservation'
import { isValidGhanaRegion, normaliseGhanaRegion } from '@/lib/cancellation-policy'
import { isRegionEnforcementEnabled } from '@/lib/feature-flags'
import { markOrderPaid } from '@/lib/orders/mark-order-paid'

// PRODUCTION RUNTIME HARDENING
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  console.log('[Checkout API] Request received')
  
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      console.log('[Checkout API] No token found - Unauthorized')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const outcome = await verifyToken(token)
    if (!outcome.authenticated) {
      console.log('[Checkout API] Invalid token - Unauthorized')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const payload = outcome

    const rateLimitCheck = rateLimit('checkout', payload.userId)(request)
    if (rateLimitCheck.success !== true) {
      return rateLimitCheck.response
    }

    // Check if Paystack is configured
    if (!isPaystackConfigured()) {
      console.error('[Checkout API] CRITICAL: Paystack not configured - PAYSTACK_SECRET_KEY missing or placeholder')
      return NextResponse.json({ 
        error: 'Payment system not configured. Please contact support.' 
      }, { status: 500 })
    }

    // Get user's cart with variants
    const cart = await getPrisma().cart.findUnique({
      where: { userId: payload.userId },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                storeId: true,
                price: true,
                dealsPrice: true,
                salesPrice: true,
                stock: true,
                reservedQuantity: true,
                availabilityType: true,
                expectedArrivalDate: true,
                estimatedFulfillmentDays: true,
                expectedRestockDate: true,
                store: {
                  select: {
                    id: true,
                    name: true,
                    slug: true,
                    mainPhoneNumber: true,
                    whatsappNumber: true,
                    location: true,
                  },
                },
              },
            },
            productVariant: { select: PUBLIC_VARIANT_SELECT },
          },
        },
      },
    })

    if (!cart || cart.items.length === 0) {
      console.log('[Checkout API] Cart is empty for user:', payload.userId)
      return NextResponse.json({ error: 'Cart is empty' }, { status: 400 })
    }

    // Validate stock for all items (variant stock takes precedence)
    // Preorder and Backorder products skip stock validation
    for (const item of cart.items) {
      const isPreorderOrBackorder = item.product.availabilityType === 'PREORDER' || 
                                     item.product.availabilityType === 'BACKORDER'
      if (isPreorderOrBackorder) {
        continue // Skip stock validation for preorder/backorder items
      }
      const availableStock = item.productVariant?.stock ?? item.product.stock
      if (availableStock < item.quantity) {
        console.log('[Checkout API] Insufficient stock for:', item.product.name)
        return NextResponse.json({
          error: `Insufficient stock for ${item.product.name}. Available: ${availableStock}`
        }, { status: 400 })
      }
    }

    // Parse customer and shipping info from request
    const { customerInfo, shippingInfo, idempotencyKey, useWalletBalance, walletAmount } = await request.json()

    // Validate the delivery region against the canonical Ghana region list.
    // Region enforcement is opt-in via REGION_ENFORCEMENT_ENABLED. When off,
    // any region is accepted and canonical spellings are normalised. When on,
    // unknown values are rejected with 400.
    const regionRaw = customerInfo?.region
    let regionValue: string | undefined =
      typeof regionRaw === 'string' ? regionRaw : undefined
    if (regionValue != null && regionValue.trim() !== '') {
      const normalised = normaliseGhanaRegion(regionValue)
      if (normalised) regionValue = normalised
    }
    if (isRegionEnforcementEnabled() && !isValidGhanaRegion(regionValue)) {
      return NextResponse.json(
        { error: 'Invalid region. Please select a valid Ghana region.' },
        { status: 400 }
      )
    }

    // Calculate subtotal
    const itemsWithPrice = cart.items.map((item: any) => ({
      ...item,
      effectivePrice: getUnitPrice(item.product, item.productVariant),
    }))
    const subtotal = itemsWithPrice.reduce(
      (sum: number, item: any) => sum + (item.effectivePrice * item.quantity),
      0
    )

    // Wallet balance application
    let walletAmountApplied = 0
    if (useWalletBalance || walletAmount) {
      const loyalty = await getPrisma().customerLoyalty.findUnique({
        where: { userId: payload.userId },
        select: { walletBalance: true },
      })

      const availableWallet = loyalty?.walletBalance ?? 0
      const requestedWallet = typeof walletAmount === 'number' && walletAmount > 0 ? walletAmount : availableWallet
      walletAmountApplied = Math.max(0, Math.min(requestedWallet, availableWallet, subtotal))
    }

    let effectiveTotal = Math.max(0, subtotal - walletAmountApplied)
    const fullyCoveredByWallet = effectiveTotal <= 0 && subtotal > 0

    // Pass Paystack processing fee onto the customer so vendor/platform nets the original total
    const processingFee = effectiveTotal > 0 ? Math.round((effectiveTotal / (1 - PAYSTACK_FEE_PERCENTAGE) - effectiveTotal) * 100) / 100 : 0
    const chargeTotal = Math.round((effectiveTotal + processingFee) * 100) / 100

    // Idempotency: dedupe requests within a short window.
    // Always generate a key if the client did not provide one.
    const effectiveIdempotencyKey = idempotencyKey || crypto.randomUUID()
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000)

    const recentOrder = await getPrisma().order.findFirst({
      where: {
        userId: payload.userId,
        idempotencyKey: effectiveIdempotencyKey,
        createdAt: { gte: tenMinutesAgo },
      },
      // Only the fields the answer below uses are selected: a read without a
      // `select` loads every column of the order, the delivery cost of the
      // vendor's rider included.
      select: {
        id: true,
        paymentStatus: true,
        walletAmountApplied: true,
        subtotal: true,
        shipping: true,
        tax: true,
        total: true,
        payment: { select: { id: true, reference: true, paystackRef: true } },
      },
    })

    if (recentOrder) {
      const isFullyCoveredByWallet = recentOrder.paymentStatus === 'PAID' &&
                                     !recentOrder.payment?.paystackRef &&
                                     recentOrder.walletAmountApplied &&
                                     recentOrder.walletAmountApplied > 0
      console.log('[Checkout API] Idempotent request detected - returning existing order:', recentOrder.id)
      return NextResponse.json({
        orderId: recentOrder.id,
        paymentId: recentOrder.payment?.id,
        reference: recentOrder.payment?.reference,
        authorizationUrl: recentOrder.payment?.paystackRef
          ? `${SITE_URL}/checkout?reference=${recentOrder.payment.reference}`
          : undefined,
        pricing: {
          subtotal: recentOrder.subtotal ?? 0,
          shipping: recentOrder.shipping ?? 0,
          tax: recentOrder.tax ?? 0,
          total: recentOrder.total,
        },
        vendorBreakdown: {},
        idempotent: true,
        fullyCoveredByWallet: isFullyCoveredByWallet,
      })
    }

    // Shipping and tax are always 0 as per business rules
    // Delivery fees are negotiated separately by vendors and delivery partners
    const shippingPrice = 0
    const tax = 0
    const total = effectiveTotal

    // Generate unique reference for the payment
    const reference = `DHV-${crypto.randomBytes(8).toString('hex').toUpperCase()}`

    // Get user's email for Paystack
    const user = await getPrisma().user.findUnique({
      where: { id: payload.userId },
      select: { email: true },
    })

    if (!user) {
      console.log('[Checkout API] User not found:', payload.userId)
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    // Create vendor breakdown for marketplace settlement
    const vendorBreakdown: Record<string, { items: any[], subtotal: number, earnings: number }> = {}
    for (const item of itemsWithPrice) {
      const storeId = item.product.storeId
      if (!vendorBreakdown[storeId]) {
        vendorBreakdown[storeId] = { items: [], subtotal: 0, earnings: 0 }
      }
      vendorBreakdown[storeId].items.push({
        productId: item.productId,
        quantity: item.quantity,
        price: item.effectivePrice,
        color: item.color,
        size: item.size,
        age: item.age,
      })
      vendorBreakdown[storeId].subtotal += item.effectivePrice * item.quantity
    }

    // Calculate vendor earnings using the configured platform commission rate
    const commissionRate = await getCommissionRate()
    for (const storeId in vendorBreakdown) {
      vendorBreakdown[storeId].earnings = Math.round(vendorBreakdown[storeId].subtotal * (1 - commissionRate) * 100) / 100
    }

// Determine order type and fulfillment status based on product availability
     let orderType = 'NORMAL'
     let fulfillmentStatus = 'PENDING'
     const hasPreorder = cart.items.some((item: any) => 
       item.product.availabilityType === 'PREORDER'
     )
     const hasBackorder = cart.items.some((item: any) => 
       item.product.availabilityType === 'BACKORDER'
     )

     if (hasPreorder) {
       orderType = 'PREORDER'
       fulfillmentStatus = 'AWAITING_STOCK'
     } else if (hasBackorder) {
       orderType = 'BACKORDER'
       fulfillmentStatus = 'AWAITING_RESTOCK'
     }

// Create order and payment record in a transaction
    const orderData: any = {
      userId: payload.userId,
      total,
       status: fullyCoveredByWallet ? 'PROCESSING' : 'PENDING',
       orderType,
      fulfillmentStatus: fullyCoveredByWallet ? 'PROCESSING' : fulfillmentStatus,
      idempotencyKey: effectiveIdempotencyKey,
      walletAmountApplied: walletAmountApplied > 0 ? walletAmountApplied : undefined,
      processorFee: processingFee > 0 ? processingFee : undefined,
      // Store customer info
     customerFirstName: customerInfo?.firstName || '',
     customerLastName: customerInfo?.lastName || '',
     customerEmail: customerInfo?.email || user.email,
     customerPhone: customerInfo?.phone || '',
     customerAddress: customerInfo?.address || '',
     customerCity: customerInfo?.city || '',
      customerRegion: regionValue ?? '',
     // Store shipping info
     shippingZone: shippingInfo?.zone || 'Other Locations',
     shippingDaysMin: shippingInfo?.estimatedDays?.min || 3,
     shippingDaysMax: shippingInfo?.estimatedDays?.max || 7,
   }
    
    try {
      orderData.subtotal = subtotal
      orderData.shipping = shippingPrice
      orderData.tax = tax
    } catch (e) {
      console.log('[Checkout API] Optional fields not available in database schema')
    }
    
    let result: { order: any; payment: any }
    try {
      result = await getPrisma().$transaction(async (prisma: any) => {
         const order = await prisma.order.create({
           data: orderData,
         })

         if (fullyCoveredByWallet) {
           const paid = await markOrderPaid(prisma, order.id, { status: 'PROCESSING' })
           if (!paid) {
             throw new Error('Order already paid')
           }
         }

         // Create payment record
        const payment = await prisma.payment.create({
          data: {
            userId: payload.userId,
            orderId: order.id,
            amount: chargeTotal,
            currency: 'GHS',
            status: fullyCoveredByWallet ? 'PAID' : 'PENDING',
            reference,
          },
        })

// Create order items with variant information and snapshots
         for (const item of itemsWithPrice) {
           await prisma.orderItem.create({
             data: {
               orderId: order.id,
               productId: item.productId,
               productVariantId: item.productVariantId || null,
               quantity: item.quantity,
               price: item.effectivePrice,
               color: item.color || null,
               size: item.size || null,
               age: item.age || null,
               // Snapshot fulfillment data at purchase time
               availabilityType: item.product.availabilityType,
               expectedArrivalDate: item.product.expectedArrivalDate || null,
               expectedRestockDate: item.product.expectedRestockDate || null,
             },
           })
         }

        if (fullyCoveredByWallet && walletAmountApplied > 0) {
          await prisma.customerLoyalty.update({
            where: { userId: payload.userId },
            data: {
              walletBalance: { decrement: walletAmountApplied },
            },
          })

          await prisma.rewardRedemption.create({
            data: {
              userId: payload.userId,
              type: 'MIXED',
              amount: walletAmountApplied,
              orderId: order.id,
              description: `Wallet balance applied to order #${order.id.slice(0, 8)}`,
              status: 'COMPLETED',
            },
          })
        }

        // Backend stock validation inside the transaction: verify that
        // stock - reservedQuantity >= requested quantity for every IN_STOCK
        // item (variant stock takes precedence), then reserve stock
        // atomically via lib/stock-reservation.ts. If anything is
        // insufficient, roll back the whole transaction so no order is
        // created when we cannot fulfill it.
        if (orderType === 'NORMAL' && !fullyCoveredByWallet) {
          const reservationItems = itemsWithPrice
            .filter((item: any) => item.product.availabilityType === 'IN_STOCK')
            .map((item: any) => ({
              productId: item.productId,
              productVariantId: item.productVariantId || undefined,
              quantity: item.quantity,
              availabilityType: item.product.availabilityType,
            }))

          if (reservationItems.length > 0) {
            for (const item of itemsWithPrice) {
              if (item.product.availabilityType !== 'IN_STOCK') continue

              const productResult = await prisma.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
                SELECT stock, "reservedQuantity" FROM products WHERE id = ${item.productId} FOR UPDATE
              `
              const productRow = productResult[0]
              if (!productRow) {
                throw new Error(`Product ${item.productId} not found`)
              }
              const availableStock = productRow.stock - productRow.reservedQuantity
              if (availableStock < item.quantity) {
                console.error(
                  '[Checkout API] Insufficient stock for',
                  item.product.name,
                  'available:',
                  availableStock,
                  'requested:',
                  item.quantity
                )
                throw new Error('INSUFFICIENT_STOCK')
              }

              if (item.productVariantId) {
                const variantResult = await prisma.$queryRaw<Array<{ stock: number; reservedQuantity: number }>>`
                  SELECT stock, "reservedQuantity" FROM product_variants WHERE id = ${item.productVariantId} FOR UPDATE
                `
                const variantRow = variantResult[0]
                const variantAvailable = variantRow ? variantRow.stock - variantRow.reservedQuantity : 0
                if (variantAvailable < item.quantity) {
                  console.error(
                    '[Checkout API] Insufficient variant stock for',
                    item.productVariantId,
                    'available:',
                    variantAvailable,
                    'requested:',
                    item.quantity
                  )
                  throw new Error('INSUFFICIENT_STOCK')
                }
              }
            }

            const reservation = await reserveStock(order.id, reservationItems, undefined, prisma)
            if (!reservation.success) {
              console.error('[Checkout API] Stock reservation failed:', reservation.error)
              throw new Error('INSUFFICIENT_STOCK')
            }
          }
        }

         return { order, payment }
       })
    } catch (dbError) {
      const message = dbError instanceof Error ? dbError.message : 'Failed to create order'
      if (message === 'INSUFFICIENT_STOCK') {
        return NextResponse.json({ error: 'Item out of stock' }, { status: 409 })
      }
      console.error('[Checkout API] Database error creating order:', dbError)
      return NextResponse.json({ 
        error: `Database error: ${message}` 
      }, { status: 500 })
    }

    // Initialize Paystack payment
    const callbackUrl = `${SITE_URL}/checkout`
    console.log('[Checkout API] Paystack initialization started - reference:', reference, 'callbackUrl:', callbackUrl)

    try {
      let paystackAuthorizationUrl: string | undefined
      if (fullyCoveredByWallet) {
        paystackAuthorizationUrl = undefined
        console.log('[Checkout API] Order fully covered by wallet - skipping Paystack initialization')
      } else {
        const paystackResponse = await initializePaystackPayment(
          user.email,
          chargeTotal,
          reference,
          callbackUrl,
          {
            orderId: result.order.id,
            userId: payload.userId,
            vendorBreakdown,
            walletAmountApplied,
          }
        )

        console.log('[Checkout API] Paystack response received - authorization_url:', paystackResponse.data.authorization_url)

        // Update payment with Paystack reference
        await getPrisma().payment.update({
          where: { id: result.payment.id },
          data: { paystackRef: paystackResponse.data.reference },
        })

        paystackAuthorizationUrl = paystackResponse.data.authorization_url
      }

      // Send order confirmation email (non-blocking, don't fail if email fails)
      const userProfile = await getPrisma().profile.findUnique({
        where: { userId: payload.userId },
      })
      const customerName = userProfile?.firstName || user?.email.split('@')[0] || 'Customer'
      if (await canSendCustomerEmail(payload.userId)) {
        sendOrderConfirmationEmail(user.email, customerName, result.order.id, subtotal, 'GHS').catch(err => {
          console.error('Failed to send order confirmation email:', err)
        })
      }

// Create in-app notification for customer
        createNotification(payload.userId, 'ORDER_PLACED', 'Order Placed', `Your order #${result.order.id.slice(0, 8)} has been placed. Total: GHS ${total.toFixed(2)}`).catch(err => {
          console.error('Failed to create notification:', err)
        })

        // Notify vendors about new orders — one query for all vendor stores
        // instead of one findUnique per store (N+1).
        const vendorStoreIds = Array.from(new Set(cart.items.map((item) => item.product.storeId).filter(Boolean)))
        if (vendorStoreIds.length > 0) {
          const stores = await getPrisma().store.findMany({
            where: { id: { in: vendorStoreIds } },
            select: { userId: true },
          })
          for (const store of stores) {
            if (store.userId) {
              createNotification(store.userId, 'ORDER_PLACED', 'New Order Received', `New order #${result.order.id.slice(0, 8)} received. Total: GHS ${total.toFixed(2)}`).catch(err => {
                console.error('Failed to create vendor notification:', err)
              })
            }
          }
        }

        // Record fulfillment events
       if (orderType === 'PREORDER') {
        const firstItem = cart.items[0]
        recordFulfillmentEvent(result.order.id, 'PREORDER_PLACED', payload.userId, {
          productName: firstItem?.product?.name,
        }).catch(err => console.error('Failed to record preorder event:', err))
      } else if (orderType === 'BACKORDER') {
        const firstItem = cart.items[0]
        recordFulfillmentEvent(result.order.id, 'BACKORDER_PLACED', payload.userId, {
          productName: firstItem?.product?.name,
        }).catch(err => console.error('Failed to record backorder event:', err))
      }

      return NextResponse.json({
        orderId: result.order.id,
        paymentId: result.payment.id,
        reference,
        authorizationUrl: paystackAuthorizationUrl,
        pricing: {
          subtotal,
          shipping: shippingPrice,
          tax,
          total,
          walletAmountApplied,
        },
        vendorBreakdown,
        fullyCoveredByWallet: !!fullyCoveredByWallet,
      })
    } catch (paystackError) {
      // If Paystack initialization fails, release any reserved stock and update payment status
      console.error('[Checkout API] Paystack initialization error:', paystackError)
      
      if (orderType === 'NORMAL' && !fullyCoveredByWallet) {
        releaseStock(result.order.id).catch(err => {
          console.error('Failed to release stock for failed Paystack init:', err)
        })
      }

      await getPrisma().payment.update({
        where: { id: result.payment.id },
        data: { 
          status: 'FAILED',
          message: paystackError instanceof Error ? paystackError.message : 'Payment initialization failed',
        },
      })

      // Update order status
      await getPrisma().order.update({
        where: { id: result.order.id },
        data: { paymentStatus: 'FAILED' },
      })

      const errorMessage = paystackError instanceof Error ? paystackError.message : 'Failed to initialize payment'
      return NextResponse.json({ 
        error: `Failed to initialize payment: ${errorMessage}` 
      }, { status: 500 })
    }
  } catch (error) {
    console.error('[Checkout API] Error initializing checkout:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}