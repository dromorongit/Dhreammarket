'use client'

import { SUPPORT_CONTACTS } from '@/lib/support-core/contacts'
import { SUPPORT_HOURS_TEXT } from '@/lib/support-core/support-hours'

export function OfflineBanner() {
  return (
    <div className="mb-2 p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-xs">
      Our support team is offline right now. Working hours are {SUPPORT_HOURS_TEXT}. You can also reach us at{' '}
      {SUPPORT_CONTACTS.email} or on WhatsApp {SUPPORT_CONTACTS.whatsapp}.
    </div>
  )
}
