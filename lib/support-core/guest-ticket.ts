export function isGuestTicket(input: { userId: string | null; guestToken: string | null }): boolean {
  return input.userId === null && typeof input.guestToken === 'string' && input.guestToken.length > 0
}
