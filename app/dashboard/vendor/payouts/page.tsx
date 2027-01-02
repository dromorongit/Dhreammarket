import VendorPayoutsValidation from './validation'
import VendorPayoutsPageClient from './page.client'

export default function VendorPayoutsPage() {
  return (
    <VendorPayoutsValidation>
      <VendorPayoutsPageClient />
    </VendorPayoutsValidation>
  )
}
