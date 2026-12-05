export function shouldShowChloe(supportCoreEnabled: boolean, hasSession: boolean): boolean {
  return supportCoreEnabled === true && !hasSession
}

export function handleKeyDown(e: { key: string; shiftKey: boolean; preventDefault: () => void }, onSend: () => void): void {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    onSend()
  }
}
