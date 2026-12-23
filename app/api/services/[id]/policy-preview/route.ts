import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { getPrisma } from '@/lib/prisma'
import { calculateBookingDeposit } from '@/lib/booking/deposit'
import { getPolicyFields, getMaxReschedules } from '@/lib/booking/policy'
import { getVendorResponseHours } from '@/lib/feature-flags'

interface RouteParams {
  params: { id: string }
}

export const dynamic = 'force-dynamic'

function toIso(date: Date): string {
  return date.toISOString()
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  const { id } = await params
  const searchParams = new URL(request.url).searchParams
  const slotId = searchParams.get('slotId')
  const quantity = Math.max(1, Number(searchParams.get('quantity') || 1))

  if (!slotId) {
    return NextResponse.json({ error: 'slotId is required' }, { status: 400 })
  }

  const service = await getPrisma().service.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      travelFee: true,
      startingPrice: true,
      category: { select: { id: true, name: true, slug: true, policy: true } },
    },
  })

  if (!service) {
    return NextResponse.json({ error: 'Service not found' }, { status: 404 })
  }

  const slot = await getPrisma().bookingSlot.findUnique({
    where: { id: slotId },
    select: { id: true, serviceId: true, startAt: true, endAt: true, price: true, currency: true, status: true },
  })

  if (!slot) {
    return NextResponse.json({ error: 'Slot not found' }, { status: 404 })
  }

  if (slot.serviceId !== service.id) {
    return NextResponse.json({ error: 'Slot does not belong to this service' }, { status: 400 })
  }

  const price = slot.price
  const currency = slot.currency || 'GHS'
  const totalAmount = price.mul(quantity)
  const travelFee = service.travelFee

  const depositCalculation = await calculateBookingDeposit(service.id, totalAmount, quantity)
  const balanceDue = totalAmount.minus(depositCalculation.depositAmount)

  const policy = getPolicyFields((service.category?.policy ?? null) as Prisma.JsonValue | null)
  const startAt = new Date(slot.startAt)
  const maxReschedules = getMaxReschedules()

  const cancelBy = new Date(startAt.getTime() - policy.cancelWindowHours * 60 * 60 * 1000)
  const lateCancelBy = new Date(startAt.getTime() - policy.lateCancelWindowHours * 60 * 60 * 1000)
  const rescheduleBy = new Date(startAt.getTime() - policy.rescheduleWindowHours * 60 * 60 * 1000)

  const tiers = [
    {
      action: 'CUSTOMER_CANCEL' as const,
      condition: `Cancel at least ${policy.cancelWindowHours} hours before the appointment`,
      deadline: toIso(cancelBy),
      refundPct: policy.cancelRefundPct,
      description: `Cancel at least ${policy.cancelWindowHours} hours before the start (by ${toIso(cancelBy)}): ${policy.cancelRefundPct}% refund of the amount paid.`,
    },
    {
      action: 'CUSTOMER_CANCEL' as const,
      condition: `Cancel between ${policy.lateCancelWindowHours} and ${policy.cancelWindowHours} hours before the appointment`,
      deadline: toIso(lateCancelBy),
      refundPct: policy.lateCancelRefundPct,
      description: `Cancel between ${policy.lateCancelWindowHours} and ${policy.cancelWindowHours} hours before the start (by ${toIso(lateCancelBy)}): ${policy.lateCancelRefundPct}% refund of the amount paid.`,
    },
    {
      action: 'CUSTOMER_CANCEL' as const,
      condition: `Cancel less than ${policy.lateCancelWindowHours} hours before the appointment`,
      deadline: toIso(lateCancelBy),
      refundPct: 0,
      description: `Cancel less than ${policy.lateCancelWindowHours} hours before the start (after ${toIso(lateCancelBy)}): no refund.`,
    },
    {
      action: 'CUSTOMER_NO_SHOW' as const,
      condition: 'Customer does not show up',
      deadline: toIso(startAt),
      refundPct: policy.noShowRefundPct,
      description: `Customer no-show: ${policy.noShowRefundPct}% refund of the amount paid.`,
    },
    {
      action: 'PROVIDER_NO_SHOW' as const,
      condition: 'Provider (vendor) does not show up',
      deadline: toIso(startAt),
      refundPct: policy.providerNoShowRefundPct,
      description: `Provider no-show: ${policy.providerNoShowRefundPct}% refund of the amount paid.`,
    },
    {
      action: 'RESCHEDULE' as const,
      condition: `Reschedule at least ${policy.rescheduleWindowHours} hours before the appointment`,
      deadline: toIso(rescheduleBy),
      refundPct: 0,
      description: `Reschedule at least ${policy.rescheduleWindowHours} hours before the start (by ${toIso(rescheduleBy)}): deposit carries over. Max ${maxReschedules} reschedules per booking.`,
    },
  ]

  const text = [
    `Service: ${service.title}`,
    `Slot: ${slot.id} (${startAt.toISOString()})`,
    `Price: ${price.toString()} ${currency}`,
    `Travel fee: ${travelFee.toString()} ${currency}`,
    `Deposit: ${depositCalculation.depositAmount.toString()} ${currency} (${depositCalculation.depositType})`,
    `Balance due on the day: ${balanceDue.toString()} ${currency}`,
    '',
    'Cancellation tiers:',
    ...tiers.map((t) => `- ${t.description}`),
    '',
    `Late arrival grace: ${policy.lateArrivalMins} minutes past start.`,
  ].join('\n')

  return NextResponse.json({
    serviceId: service.id,
    serviceTitle: service.title,
    slotId: slot.id,
    slotStartAt: toIso(startAt),
    slotEndAt: toIso(new Date(slot.endAt)),
    quantity,
    price: price.toString(),
    travelFee: travelFee.toString(),
    currency,
    totalAmount: totalAmount.toString(),
    deposit: {
      amount: depositCalculation.depositAmount.toString(),
      type: depositCalculation.depositType,
      depositPct: policy.depositPct,
    },
    balanceDue: balanceDue.toString(),
    policy: {
      cancelWindowHours: policy.cancelWindowHours,
      cancelRefundPct: policy.cancelRefundPct,
      lateCancelWindowHours: policy.lateCancelWindowHours,
      lateCancelRefundPct: policy.lateCancelRefundPct,
      noShowRefundPct: policy.noShowRefundPct,
      providerNoShowRefundPct: policy.providerNoShowRefundPct,
      lateArrivalMins: policy.lateArrivalMins,
      rescheduleWindowHours: policy.rescheduleWindowHours,
      maxReschedules,
    },
    cancellationTiers: tiers,
    vendorResponseHours: getVendorResponseHours(),
    text,
  })
}
