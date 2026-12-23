import { NextResponse } from 'next/server'
import { getPrisma } from '@/lib/prisma'
import { verifyPaystackPayment } from '@/lib/paystack'
import { calculateFinancialBreakdown } from '@/lib/revenue'
import { recordFulfillmentEvent } from '@/lib/fulfillment-events'
import { reserveStock, releaseStock } from '@/lib/stock-reservation'
import { handleLatePayment } from '@/lib/late-payment'
import { checkPaystackAmount } from '@/lib/payment-checks'
import { createRefund } from '@/lib/refunds/refund-service'
import { createAuditLog } from '@/lib/audit-log'
import { createNotification } from '@/lib/notifications'
import { markOrderPaid } from '@/lib/orders/mark-order-paid'
import { sendPaymentFailedEmail } from '@/lib/email'
import { NotificationType } from '@prisma/client'
import crypto from 'crypto'

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY

function verifyPaystackSignature(body: string, signature: string | undefined): boolean {
  if (!signature) return false
  if (!PAYSTACK_SECRET_KEY) return false

  const expectedSignature = crypto
    .createHmac('sha512', PAYSTACK_SECRET_KEY)
    .update(body)
    .digest('hex')

  return crypto.timingSafeEqual(
    Buffer.from(signature, 'hex'),
    Buffer.from(expectedSignature, 'hex')
  )
}

export async function handleOrderWebhook(body: string, signature: string | undefined): Promise<NextResponse> {
  try {
    if (!verifyPaystackSignature(body, signature ?? undefined)) {
      console.error('[Payment Webhook] Invalid signature - rejecting webhook')
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
    }

    const parsedBody = JSON.parse(body)
    const reference = parsedBody.data?.reference

    if (!reference) {
      return NextResponse.json({ error: 'Reference is required' }, { status: 400 })
    }

    const payment = await getPrisma().payment.findUnique({
      where: { reference },
      include: {
        order: true,
      },
    })

    if (!payment) {
      return NextResponse.json({ error: 'Payment not found' }, { status: 404 })
    }

    const paystackResponse = await verifyPaystackPayment(reference)
    const paymentStatus = paystackResponse.data.status

    // Amount and currency validation against Paystack's charged amount.
    // payment.amount is chargeTotal (checkout/route.ts:302), exactly what is
    // sent to Paystack (lib/paystack.ts:127). A mismatch indicates an error,
    // never a legitimate wallet/discount/fee variation.
    if (paymentStatus === 'success') {
      const amountCheck = checkPaystackAmount(paystackResponse.data, payment)
      if (amountCheck.wrongCurrency || amountCheck.underpaid) {
        // Mark payment PAID (customer did pay) for idempotency on repeat calls.
        await getPrisma().payment.update({
          where: { id: payment.id },
          data: {
            status: 'PAID',
            message: `Amount mismatch - ${amountCheck.wrongCurrency ? 'wrong currency' : 'underpaid'}`,
            paystackRef: payment.reference,
          },
        })
        // Cancel the order and release any reserved stock.
        await getPrisma().order.update({
          where: { id: payment.orderId },
          data: { status: 'CANCELLED', paymentStatus: 'PAID' },
        })
        const orderForRelease = await getPrisma().order.findUnique({
          where: { id: payment.orderId },
          select: { orderType: true },
        })
        if (orderForRelease && orderForRelease.orderType === 'NORMAL') {
          await releaseStock(payment.orderId).catch(err => {
            console.error('Failed to release stock for amount mismatch:', err)
          })
        }

        if (amountCheck.wrongCurrency) {
          // Wrong currency: do not auto-refund. Mark needs-attention and
          // notify super admins with the reference, paid amount, and currency.
          const superAdmins = await getPrisma().user.findMany({
            where: { role: 'SUPER_ADMIN' },
            select: { id: true },
          })
          for (const admin of superAdmins) {
            await createNotification(
              admin.id,
              'ORDER_STATUS_UPDATED',
              'Wrong currency payment needs review',
              `Order ${payment.orderId} received ${amountCheck.paystackAmountGhs} ${paystackResponse.data.currency} but expected ${amountCheck.storedAmountGhs} ${payment.currency}. Reference: ${payment.reference}`,
            ).catch(() => {})
          }
          // Return 2xx so Paystack does not retry.
          return NextResponse.json({
            received: true,
            error: 'Payment currency mismatch',
            amountCheck,
          })
        }

        // Underpaid, correct currency: refund exactly the amount Paystack
        // received, then cancel and release stock.
        try {
          const orderItems = await getPrisma().orderItem.findMany({
            where: { orderId: payment.orderId },
            select: { id: true, price: true, quantity: true },
          })
          const remainingPesewas = Math.round(amountCheck.paystackAmountGhs * 100)
          const refundItems: Array<{ orderItemId: string; amount: number }> = []
          let remaining = remainingPesewas
          for (const item of orderItems) {
            if (remaining <= 0) break
            const itemGrossPesewas = Math.round((item.price ?? 0) * item.quantity * 100)
            const amountPesewas = Math.min(itemGrossPesewas, remaining)
            if (amountPesewas > 0) {
              refundItems.push({ orderItemId: item.id, amount: amountPesewas / 100 })
              remaining -= amountPesewas
            }
          }
          if (refundItems.length > 0) {
            await createRefund({
              orderId: payment.orderId,
              items: refundItems,
              source: 'CUSTOMER_CANCEL',
              reference: payment.reference,
              actor: {
                triggeredByUserId: payment.userId,
                triggeredByRole: 'SYSTEM',
              },
            })
          }
        } catch (refundErr) {
          // Refund could not be started - notify admins for manual review.
          const superAdmins = await getPrisma().user.findMany({
            where: { role: 'SUPER_ADMIN' },
            select: { id: true },
          })
          for (const admin of superAdmins) {
            await createNotification(
              admin.id,
              'ORDER_STATUS_UPDATED',
              'Underpaid refund needs manual review',
              `Order ${payment.orderId} was underpaid by Paystack and the automatic refund could not be started. Reference: ${payment.reference}`,
            ).catch(() => {})
          }
        }
        // Return 2xx so Paystack does not retry.
        return NextResponse.json({
          received: true,
          error: 'Payment amount mismatch',
          amountCheck,
        })
      }
      if (amountCheck.overpaid) {
        const superAdmins = await getPrisma().user.findMany({
          where: { role: 'SUPER_ADMIN' },
          select: { id: true },
        })
        for (const admin of superAdmins) {
          await createNotification(
            admin.id,
            'ORDER_STATUS_UPDATED',
            'Payment overpaid',
            `Order ${payment.orderId} was overpaid: Paystack charged ${amountCheck.paystackAmountGhs} GHS, expected ${amountCheck.storedAmountGhs} GHS. Reference: ${payment.reference}`,
          ).catch(() => {})
        }
      }
    }

    if (payment.status === 'PAID') {
      return NextResponse.json({ received: true, alreadyProcessed: true })
    }

    // Late payment: order was cancelled by the expiry cron but Paystack
    // confirms the transaction succeeded. Attempt to fulfil or refund.
    if (payment.order?.status === 'CANCELLED' && payment.status === 'FAILED' && paymentStatus === 'success') {
      const late = await handleLatePayment(payment.orderId, payment.reference, paystackResponse.data)
      return NextResponse.json({ received: true, alreadyProcessed: late.alreadyProcessed, latePayment: late })
    }

    if (payment.order?.status !== 'PENDING') {
      return NextResponse.json({ received: true, alreadyProcessed: true })
    }

    if (paymentStatus !== 'success') {
      const isAbandoned = paymentStatus === 'abandoned'
      const isCancelled = paymentStatus === 'cancelled'
      const failedStatus = (isAbandoned || isCancelled) ? 'CANCELLED' : 'FAILED'

      await getPrisma().$transaction(async (prisma: any) => {
        await prisma.payment.update({
          where: { id: payment.id },
          data: {
            status: failedStatus,
            message: isAbandoned ? 'Payment abandoned via webhook' : isCancelled ? 'Payment cancelled via webhook' : 'Payment failed via webhook',
          },
        })

        await prisma.order.update({
          where: { id: payment.orderId },
          data: {
            paymentStatus: failedStatus,
            status: 'CANCELLED',
          },
        })
      })

      await createAuditLog({
        userId: payment.userId,
        userRole: 'SYSTEM',
        action: 'PAYMENT_FAILED',
        entityType: 'ORDER',
        entityId: payment.orderId,
        afterData: {
          paymentId: payment.id,
          reference: payment.reference,
          status: failedStatus,
        },
      })

      const orderForRelease = await getPrisma().order.findUnique({
        where: { id: payment.orderId },
      })

      if (orderForRelease && orderForRelease.orderType === 'NORMAL') {
        releaseStock(payment.orderId).catch(err => {
          console.error('Failed to release stock for failed payment:', err)
        })
      }

      if (payment.userId) {
        const customer = await getPrisma().user.findUnique({
          where: { id: payment.userId },
          select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } },
        })

        if (customer) {
          const customerName = `${customer.profile?.firstName || ''} ${customer.profile?.lastName || ''}`.trim() || 'Customer'
          createNotification(
            customer.id,
            'PAYMENT_FAILED',
            'Payment Failed',
            'Your payment could not be completed and your order was not placed. If you were charged, contact support.'
          ).catch(err => {
            console.error('Failed to create payment failed notification:', err)
          })

          if (customer.email) {
            sendPaymentFailedEmail(customer.email, customerName, payment.orderId).catch(err => {
              console.error('Failed to send payment failed email:', err)
            })
          }
        }
      }

      return NextResponse.json({ received: true })
    }

     const transactionResult = await getPrisma().$transaction(async (prisma: any) => {
       const paid = await markOrderPaid(prisma, payment.orderId, { status: 'PROCESSING' })
       if (!paid) {
         return { paid: false, orderItems: [] }
       }

       await prisma.payment.update({
         where: { id: payment.id },
         data: {
           status: 'PAID',
           message: 'Payment successful via webhook',
         },
       })

       const orderItems = await prisma.orderItem.findMany({
        where: { orderId: payment.orderId },
        include: {
          product: {
            include: {
              store: {
                include: {
                  user: true,
                },
              },
            },
          },
        },
      })

      let grossAmount = 0
      for (const item of orderItems) {
        grossAmount += item.price * item.quantity
      }

      // Actual charged amount from Paystack (includes passed-through processing fee)
      const actualChargedAmount = paystackResponse.data.amount / 100

      // Processor fee is the difference between what customer paid and original order total
      const processorFee = Math.max(0, Math.round((actualChargedAmount - grossAmount) * 100) / 100)

      // Financial breakdown: fee is pass-through, so commission/earnings stay on original total
      const financialBreakdown = await calculateFinancialBreakdown(grossAmount, 0)

      await prisma.order.update({
        where: { id: payment.orderId },
        data: {
          grossAmount: actualChargedAmount,
          processorFee: processorFee,
          netAmount: financialBreakdown.netAmount,
          platformCommission: financialBreakdown.platformCommission,
          vendorEarnings: financialBreakdown.vendorEarnings,
          commissionRate: financialBreakdown.commissionRate,
          total: grossAmount,
        },
      })

      for (const item of orderItems) {
        const itemGross = item.price * item.quantity
        const itemProcessorFee = Math.round((itemGross / grossAmount) * processorFee * 100) / 100

        const itemFinancialBreakdown = await calculateFinancialBreakdown(
          itemGross,
          0
        )

        await prisma.orderItem.update({
          where: { id: item.id },
          data: {
            grossAmount: itemFinancialBreakdown.grossAmount,
            processorFee: itemProcessorFee,
            netAmount: itemFinancialBreakdown.netAmount,
            platformCommission: itemFinancialBreakdown.platformCommission,
            vendorEarnings: itemFinancialBreakdown.vendorEarnings,
            commissionRate: itemFinancialBreakdown.commissionRate,
          },
        })
      }

        return { orderItems, paid: true }
     })

    const paid = transactionResult.paid
    if (!paid) {
      return NextResponse.json({ received: true, alreadyProcessed: true })
    }

    // Notify the customer to book any service linked to a purchased product.
    try {
      const customerId = payment.userId
      if (customerId && transactionResult.orderItems.length) {
        const orderItems: { product?: { id?: string } | null }[] = transactionResult.orderItems
        const productIds: string[] = [
          ...new Set(
            orderItems
              .map((item) => item.product?.id)
              .filter((id): id is string => Boolean(id)),
          ),
        ]
        if (productIds.length) {
          const links = await getPrisma().productServiceLink.findMany({
            where: { productId: { in: productIds } },
            select: { productId: true, label: true, service: { select: { id: true, title: true } } },
          })
          const linkByProduct = new Map<string, { label: string; service: { id: string; title: string } }>()
          for (const l of links) {
            linkByProduct.set(l.productId, { label: l.label, service: l.service })
          }
          for (const item of transactionResult.orderItems) {
            const link = linkByProduct.get(item.product?.id ?? '')
            if (link) {
              await createNotification(
                customerId,
                NotificationType.BOOKING_CREATED,
                'Book your service',
                `You bought "${item.product?.name}". Book your ${link.label} appointment now.`
              ).catch(() => {})
            }
          }
        }
      }
    } catch {
      // Non-fatal: notifications must not fail a payment webhook.
    }

    const order = await getPrisma().order.findUnique({
      where: { id: payment.orderId },
    })

    if (order && order.orderType === 'NORMAL') {
      const reservationItems = transactionResult.orderItems
        .filter((item: any) => item.availabilityType === 'IN_STOCK' || !item.availabilityType)
        .map((item: any) => ({
          productId: item.productId,
          productVariantId: item.productVariantId || undefined,
          quantity: item.quantity,
          availabilityType: (item.availabilityType || 'IN_STOCK') as 'IN_STOCK' | 'PREORDER' | 'BACKORDER',
        }))

      if (reservationItems.length > 0) {
        await reserveStock(payment.orderId, reservationItems)
      }
    }

    try {
      const { checkAndQualifyInfluencerReferral } = await import('@/lib/influencer/qualification-service')
      if (payment.userId) {
        await checkAndQualifyInfluencerReferral(payment.userId)
      }
    } catch (qualifyError) {
      console.error('Influencer qualification check failed after payment webhook:', qualifyError)
    }

    if (order && order.walletAmountApplied && order.walletAmountApplied > 0 && payment.userId) {
      await getPrisma().$transaction(async (tx: any) => {
        await tx.customerLoyalty.update({
          where: { userId: payment.userId },
          data: {
            walletBalance: { decrement: order.walletAmountApplied },
          },
        })

        await tx.rewardRedemption.create({
          data: {
            userId: payment.userId,
            type: 'MIXED',
            amount: order.walletAmountApplied,
            orderId: payment.orderId,
            description: `Wallet balance applied to order #${payment.orderId.slice(0, 8)}`,
            status: 'COMPLETED',
          },
        })
      })
    }

    recordFulfillmentEvent(payment.orderId, 'PAYMENT_CONFIRMED').catch(err => {
      console.error('Failed to record payment confirmed event:', err)
    })

    if (payment.userId) {
      const cart = await getPrisma().cart.findUnique({
        where: { userId: payment.userId },
      })
      if (cart) {
        await getPrisma().cartItem.deleteMany({
          where: { cartId: cart.id },
        })
      }
    }

    await createAuditLog({
      userId: payment.userId,
      userRole: 'SYSTEM',
      action: 'PAYMENT_CONFIRMED',
      entityType: 'ORDER',
      entityId: payment.orderId,
      afterData: {
        paymentId: payment.id,
        reference: payment.reference,
        amount: payment.amount,
      },
    })

    return NextResponse.json({ received: true })
  } catch (error) {
    console.error('Error processing payment webhook:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
