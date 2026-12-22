import VendorDashboardValidation from '@/app/dashboard/vendor/validation'
import VendorBookingDetailPage from './page.client'

export default async function VendorBookingDetailPageWrapper({ params }: { params: { id: string } }) {
  return (
    <VendorDashboardValidation>
      <VendorBookingDetailPage bookingId={params.id} />
    </VendorDashboardValidation>
  )
}