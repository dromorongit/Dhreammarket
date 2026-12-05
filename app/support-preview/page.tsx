import { notFound } from 'next/navigation'
import { supportCoreMode } from '@/lib/support-core/proxy'

// Preview mode: a page where the tester submits the preview key by POST to
// /api/support-preview/key. Only rendered when SUPPORT_CORE_MODE=preview.
export default function SupportPreviewPage() {
  if (supportCoreMode() !== 'preview') {
    notFound()
  }

  return (
    <form action="/api/support-preview/key" method="POST" noValidate>
      <h2>Chloe support preview</h2>
      <p>Enter the preview key to unlock Chloe and the support-core routes.</p>
      <label htmlFor="preview-key">Preview key</label>
      <input id="preview-key" name="key" type="password" required autoComplete="off" />
      <button type="submit">Unlock preview</button>
    </form>
  )
}
