import { describe, it, expect } from 'vitest'
import { SUPPORT_CONTACTS } from './contacts'

describe('SUPPORT_CONTACTS', () => {
  it('has the exact email, phones and WhatsApp values', () => {
    expect(SUPPORT_CONTACTS.email).toBe('support@dhreamarket.com')
    expect(SUPPORT_CONTACTS.phones).toEqual(['+233 59 652 2239', '+233 27 935 4362'])
    expect(SUPPORT_CONTACTS.whatsapp).toBe('+44 7869 840464')
  })
})
