import { isWithinSupportHours } from '@/lib/support-core/support-hours'

export function shouldShowChloe(supportCoreEnabled: boolean, hasSession: boolean): boolean {
  return supportCoreEnabled === true && !hasSession
}

export function shouldShowOfflineBanner(now: Date, view: 'closed' | 'welcome' | 'chat' | 'thread' | 'contacts'): boolean {
  if (view === 'closed') return false
  return !isWithinSupportHours(now)
}

export function handleKeyDown(e: { key: string; shiftKey: boolean; preventDefault: () => void }, onSend: () => void): void {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    onSend()
  }
}

export function shouldOpenThreadOnLoad({
  initial,
  hasConversation,
  status,
  widgetClosed,
}: {
  initial: boolean
  hasConversation: boolean
  status: string
  widgetClosed: boolean
}): boolean {
  if (!initial) return false
  if (!hasConversation) return false
  if (widgetClosed) return false
  if (status === 'CLOSED') return false
  return true
}

export function shouldOpenThreadOnOpen({
  prevView,
  view,
  threadStatus,
}: {
  prevView: string
  view: string
  threadStatus: string
}): boolean {
  if (prevView !== 'closed') return false
  if (view === 'closed') return false
  if (view === 'thread') return false
  if (!threadStatus) return false
  if (threadStatus === 'CLOSED') return false
  return true
}

export function computeKeyboardOffset({
  layoutHeight,
  visualHeight,
  visualOffsetTop,
}: {
  layoutHeight: number
  visualHeight: number
  visualOffsetTop: number
}): number {
  if (
    !Number.isFinite(layoutHeight) ||
    !Number.isFinite(visualHeight) ||
    !Number.isFinite(visualOffsetTop)
  ) {
    return 0
  }
  const offset = Math.round(layoutHeight - visualHeight - visualOffsetTop)
  return Math.max(0, offset)
}
