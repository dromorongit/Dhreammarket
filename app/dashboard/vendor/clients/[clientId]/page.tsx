import VendorClientDetailValidation from './validation'
import VendorClientDetailPageClient from './page.client'

export default async function VendorClientDetailPage({
  params,
}: {
  params: { clientId: string }
}) {
  return (
    <VendorClientDetailValidation>
      <VendorClientDetailPageClient clientId={params.clientId} />
    </VendorClientDetailValidation>
  )
}
