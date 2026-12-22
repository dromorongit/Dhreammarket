import VendorAvailabilityValidation from './validation'
import VendorAvailabilityPageClient from './page.client'

export default function VendorAvailabilityPage() {
  return (
    <VendorAvailabilityValidation>
      <VendorAvailabilityPageClient />
    </VendorAvailabilityValidation>
  )
}
