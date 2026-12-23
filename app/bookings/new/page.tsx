import { Metadata } from 'next'
import { getPrisma } from '@/lib/prisma'
import BookingFlowClient from './booking-flow-client'
import { SITE_URL } from '@/lib/site-config'

interface BookingFlowPageProps {
  params: { serviceId?: string }
}

export async function generateMetadata({ params }: BookingFlowPageProps): Promise<Metadata> {
  const serviceId = params.serviceId
  let title = 'Book a Service - Dhream Market'
  let description = 'Book a professional service from verified vendors on Dhream Market.'
  if (serviceId) {
    try {
      const service = await getPrisma().service.findUnique({
        where: { id: serviceId },
        select: { title: true },
      })
      if (service) {
        title = `Book ${service.title} - Dhream Market`
        description = `Book ${service.title} from a verified vendor on Dhream Market.`
      }
    } catch {
      // ignore
    }
  }
  return { title, description }
}

export default async function BookingNewPage({ params }: BookingFlowPageProps) {
  return <BookingFlowClient initialServiceId={params.serviceId ?? undefined} />
}
