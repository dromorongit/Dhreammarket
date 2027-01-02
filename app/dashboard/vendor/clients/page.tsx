import VendorClientsValidation from './validation'
import VendorClientsPageClient from './page.client'

export default function VendorClientsPage() {
  return (
    <VendorClientsValidation>
      <VendorClientsPageClient />
    </VendorClientsValidation>
  )
}
