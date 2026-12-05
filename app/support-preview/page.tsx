import { notFound } from 'next/navigation'
import { supportCoreMode } from '@/lib/support-core/proxy'

// Preview mode: a page where the tester submits the preview key by POST to
// /api/support-preview/key. Only rendered when SUPPORT_CORE_MODE=preview.
export default function SupportPreviewPage({
  searchParams,
}: {
  searchParams?: { error?: string }
}) {
  if (supportCoreMode() !== 'preview') {
    notFound()
  }

  const error = searchParams?.error

  return (
    <form action="/api/support-preview/key" method="POST" noValidate className="space-y-4 max-w-md">
      <h2 className="text-2xl font-bold text-slate-900">Chloe support preview</h2>
      <p className="text-slate-600">
        Enter the preview key to unlock Chloe and the support-core routes.
      </p>
      {error && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          Invalid preview key. Please try again.
        </p>
      )}
      <div className="space-y-2">
        <label htmlFor="preview-key" className="block text-sm font-medium text-slate-700">
          Preview key
        </label>
        <input
          id="preview-key"
          name="key"
          type="password"
          required
          autoComplete="off"
          className="w-full px-4 py-3 border border-slate-300 rounded-lg focus:ring-2 focus:ring-royal-blue focus:border-transparent"
        />
      </div>
      <button
        type="submit"
        className="w-full px-4 py-3 bg-royal-blue text-white rounded-lg font-medium hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-royal-blue focus:ring-offset-2"
      >
        Unlock preview
      </button>
    </form>
  )
}
