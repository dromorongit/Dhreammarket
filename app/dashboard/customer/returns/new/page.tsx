import { notFound } from 'next/navigation'
import { redirect } from 'next/navigation'
import Image from 'next/image'
import Link from 'next/link'
import { Button } from '@/components/Button'
import { isReturnsFlowEnabled } from '@/lib/feature-flags'
import { getCustomerSession } from '@/lib/returns/ui/server'
import { getOrderItemEligibility } from '@/lib/returns/ui/eligibility'
import { NotFoundError } from '@/lib/returns/ui/server'
import { REASON_ORDER, type ReturnReason } from '@/lib/returns/ui/reasons'
import { MultiReturnRequestForm } from '@/components/returns/MultiReturnRequestForm'
import { eligibilityReasonToCopy } from '@/lib/returns/ui/errors'
import { formatGhs } from '@/lib/returns/ui/amount'
import { Card } from '@/components/Card'

export const dynamic = 'force-dynamic'

export default async function NewReturnPage({
  searchParams,
}: {
  searchParams: { orderItemId?: string | string[]; reason?: string }
}) {
  if (!isReturnsFlowEnabled()) {
    notFound()
  }

  const raw = searchParams.orderItemId
  const orderItemIds: string[] = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
    ? raw.split(',').filter(Boolean)
    : []

  const reasonParam = searchParams.reason ?? 'NOT_RECEIVED'

  const returnUrl = `/dashboard/customer/returns/new?${orderItemIds.map((id) => `orderItemId=${encodeURIComponent(id)}`).join('&')}&reason=${encodeURIComponent(reasonParam)}`

  const session = await getCustomerSession()
  if (!session) {
    redirect('/login?redirect=' + encodeURIComponent(returnUrl))
  }

  if (orderItemIds.length === 0) {
    notFound()
  }

  const items: any[] = []
  let order: any = null
  let windowDays = 0

  for (const orderItemId of orderItemIds) {
    try {
      const elig = await getOrderItemEligibility(session.userId, orderItemId)
      items.push(elig)
      order = elig.order
      windowDays = elig.windowDays
    } catch (error) {
      if (error instanceof NotFoundError) {
        continue
      }
      throw error
    }
  }

  if (items.length === 0) {
    notFound()
  }

  const allIneligible = items.every((i) => !i.eligibility.eligible)
  if (allIneligible) {
    const copy = eligibilityReasonToCopy(items[0].eligibility.reason)
    return (
      <div className="min-h-screen bg-slate-50 py-8">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8">
          <Link href="/dashboard/customer/orders" className="text-royal-blue hover:text-royal-blue/80 text-sm font-medium mb-4 inline-block">
            ← Back to My Orders
          </Link>
          <Card variant="outline" className="mt-4">
            <div className="p-8 text-center">
              <p className="text-lg font-semibold text-deep-navy mb-2">Cannot open a return for these items</p>
              <p className="text-slate-600 mb-4">{copy.message}</p>
              {copy.action && <p className="text-sm text-slate-500">{copy.action}</p>}
              <p className="text-sm text-slate-500 mt-4">
                Order {order.id.slice(-6).toUpperCase()} · {formatGhs(String(order.total))} · Status:{' '}
                {order.status}
              </p>
              <Link href={`/dashboard/customer/orders/${order.id}`}>
                <Button variant="outline" size="sm">
                  View order
                </Button>
              </Link>
            </div>
          </Card>
        </div>
      </div>
    )
  }

  const defaultReason = REASON_ORDER.includes(reasonParam as ReturnReason)
    ? (reasonParam as ReturnReason)
    : undefined

  return (
    <div className="min-h-screen bg-slate-50 py-8">
      <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8">
        <Link href="/dashboard/customer/orders" className="text-royal-blue hover:text-royal-blue/80 text-sm font-medium mb-4 inline-block">
          ← Back to My Orders
        </Link>
        <Card className="mt-4">
          <div className="p-6">
            <p className="text-sm text-slate-500 mb-4">
              Select the item(s) you want to return. Each selected item opens its own return case and holds
              that item&rsquo;s money until the return is resolved.
            </p>
            <MultiReturnRequestForm
              items={items.map((i) => ({
                id: i.item.id,
                name: i.item.name,
                quantity: i.item.quantity,
                price: i.item.price,
                imageUrl: i.item.imageUrl,
                maxRefundAmount: i.eligibility.maxRefundAmount.toString(),
                eligible: i.eligibility.eligible,
                reason: i.eligibility.reason,
              }))}
              order={order}
              windowDays={windowDays}
              vendorResponseHours={72}
              defaultReason={defaultReason}
              preselectedIds={new Set(orderItemIds)}
            />
          </div>
        </Card>
      </div>
    </div>
  )
}
