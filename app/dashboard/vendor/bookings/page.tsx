import VendorDashboardValidation from '@/app/dashboard/vendor/validation'
import VendorBookingsPage from './page.client'

export default async function VendorBookingsPageWrapper() {
  return (
    <VendorDashboardValidation>
      <VendorBookingsPage />
    </VendorDashboardValidation>
  )
}